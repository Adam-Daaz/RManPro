-- Stage E — Phase 15, batch 2: Row-Level Security on stock and recipe tables,
-- plus security_invoker on the four reporting views.
--
-- Tables (19): inventory_categories, inventory_count_items, inventory_counts,
-- inventory_items, inventory_lots, inventory_stock, inventory_transactions,
-- inventory_transfer_items, inventory_transfers, inventory_usage,
-- purchase_orders, purchase_order_items, recipe_categories,
-- recipe_cost_history, recipe_lines, recipe_price_changes, recipes, suppliers,
-- supplier_prices.
--
-- Policy shape (same for every table):
--   FOR ALL
--   USING      (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid)
--   WITH CHECK (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid)
-- plus ENABLE ROW LEVEL SECURITY and FORCE ROW LEVEL SECURITY.
--
-- Views (4): inventory_waste_movements, v_inventory_alerts,
-- v_inventory_stock_alerts, v_menu_item_cost. They are owned by the owner role
-- and would bypass RLS on their base tables. security_invoker = true makes the
-- caller's role and tenant setting apply. Every base table they read is covered
-- by batch 1, batch 2, or a later batch (branches in batch 4).
--
-- Rollback: run database/rollback/disable_rls_batch2.sql (not part of
-- migrate.sh). It disables RLS, drops the policy on these 19 tables and resets
-- security_invoker on the four views. Re-running this file is safe.

DO $$
DECLARE
    t        text;
    v_tables text[] := ARRAY[
        'inventory_categories',
        'inventory_count_items',
        'inventory_counts',
        'inventory_items',
        'inventory_lots',
        'inventory_stock',
        'inventory_transactions',
        'inventory_transfer_items',
        'inventory_transfers',
        'inventory_usage',
        'purchase_orders',
        'purchase_order_items',
        'recipe_categories',
        'recipe_cost_history',
        'recipe_lines',
        'recipe_price_changes',
        'recipes',
        'suppliers',
        'supplier_prices'
    ];
    v_views text[] := ARRAY[
        'inventory_waste_movements',
        'v_inventory_alerts',
        'v_inventory_stock_alerts',
        'v_menu_item_cost'
    ];
    v_tenant text := 'NULLIF(current_setting(''app.restaurant_id'', true), '''')::uuid';
    v_enabled int;
    v_views_ok int;
BEGIN
    FOREACH t IN ARRAY v_tables LOOP
        IF NOT EXISTS (
            SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = t
               AND column_name = 'restaurant_id'
        ) THEN
            RAISE EXCEPTION 'RLS batch 2: table % has no restaurant_id column', t;
        END IF;

        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', t);
        EXECUTE format(
            'CREATE POLICY tenant_isolation ON public.%I FOR ALL '
            'USING (restaurant_id = %s) WITH CHECK (restaurant_id = %s)',
            t, v_tenant, v_tenant
        );
    END LOOP;

    SELECT count(*) INTO v_enabled
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = ANY (v_tables)
       AND c.relrowsecurity AND c.relforcerowsecurity;
    IF v_enabled <> array_length(v_tables, 1) THEN
        RAISE EXCEPTION 'RLS batch 2: expected % tables with RLS enabled and forced, found %',
            array_length(v_tables, 1), v_enabled;
    END IF;

    FOREACH t IN ARRAY v_views LOOP
        IF NOT EXISTS (
            SELECT 1 FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relname = t AND c.relkind = 'v'
        ) THEN
            RAISE EXCEPTION 'RLS batch 2: view % not found', t;
        END IF;
        EXECUTE format('ALTER VIEW public.%I SET (security_invoker = true)', t);
    END LOOP;

    SELECT count(*) INTO v_views_ok
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = ANY (v_views)
       AND c.relkind = 'v'
       AND 'security_invoker=true' = ANY (COALESCE(c.reloptions, ARRAY[]::text[]));
    IF v_views_ok <> array_length(v_views, 1) THEN
        RAISE EXCEPTION 'RLS batch 2: expected % views with security_invoker, found %',
            array_length(v_views, 1), v_views_ok;
    END IF;

    RAISE NOTICE 'RLS batch 2: % tables enabled, forced and policied; % views security_invoker',
        v_enabled, v_views_ok;
END
$$;

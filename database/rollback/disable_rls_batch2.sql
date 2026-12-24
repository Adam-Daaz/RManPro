-- Rollback for database/96_rls_batch2.sql (Stage E Phase 15, batch 2).
-- Not registered in database/migrate.sh. Run by hand as the owner role:
--   psql "$DATABASE_URL_MIGRATE" -f database/rollback/disable_rls_batch2.sql
-- Disables RLS and drops the tenant policy on the 19 batch 2 tables, and resets
-- security_invoker on the four reporting views.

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
BEGIN
    FOREACH t IN ARRAY v_tables LOOP
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', t);
        EXECUTE format('ALTER TABLE public.%I NO FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', t);
    END LOOP;
    FOREACH t IN ARRAY v_views LOOP
        EXECUTE format('ALTER VIEW public.%I RESET (security_invoker)', t);
    END LOOP;
    RAISE NOTICE 'RLS batch 2 rollback: % tables and % views reset',
        array_length(v_tables, 1), array_length(v_views, 1);
END
$$;

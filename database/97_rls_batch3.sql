-- Stage E — Phase 16, batch 3: Row-Level Security on customers, discounts,
-- promotions, margin alerts, aggregator tables, report and log tables,
-- sync_batches and idempotency_keys.
--
-- Tables (18): aggregator_channels, aggregator_menu_map, aggregator_orders,
-- aggregator_status_pushes, attendance, customers, discounts, idempotency_keys,
-- login_attempts, margin_alerts, order_discounts, order_item_modifiers,
-- order_splits, receipt_deliveries, schedules, staff_devices, sync_batches,
-- zatca_credentials.
--
-- Policy shape (same as batches 1 and 2):
--   FOR ALL
--   USING      (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid)
--   WITH CHECK (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid)
-- plus ENABLE ROW LEVEL SECURITY and FORCE ROW LEVEL SECURITY.
--
-- Rollback: run database/rollback/disable_rls_batch3.sql (not part of
-- migrate.sh). Re-running this file is safe.

DO $$
DECLARE
    t        text;
    v_tables text[] := ARRAY[
        'aggregator_channels',
        'aggregator_menu_map',
        'aggregator_orders',
        'aggregator_status_pushes',
        'attendance',
        'customers',
        'discounts',
        'idempotency_keys',
        'login_attempts',
        'margin_alerts',
        'order_discounts',
        'order_item_modifiers',
        'order_splits',
        'receipt_deliveries',
        'schedules',
        'staff_devices',
        'sync_batches',
        'zatca_credentials'
    ];
    v_tenant text := 'NULLIF(current_setting(''app.restaurant_id'', true), '''')::uuid';
    v_enabled int;
BEGIN
    FOREACH t IN ARRAY v_tables LOOP
        IF NOT EXISTS (
            SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = t
               AND column_name = 'restaurant_id'
        ) THEN
            RAISE EXCEPTION 'RLS batch 3: table % has no restaurant_id column', t;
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
        RAISE EXCEPTION 'RLS batch 3: expected % tables with RLS enabled and forced, found %',
            array_length(v_tables, 1), v_enabled;
    END IF;

    -- Indexes: restaurant_id leads an index on tables that lacked one.
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_aggregator_channels_restaurant ON public.aggregator_channels (restaurant_id)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_aggregator_menu_map_restaurant ON public.aggregator_menu_map (restaurant_id)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_aggregator_orders_restaurant ON public.aggregator_orders (restaurant_id)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_idempotency_keys_restaurant ON public.idempotency_keys (restaurant_id)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_login_attempts_restaurant ON public.login_attempts (restaurant_id)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_order_discounts_restaurant ON public.order_discounts (restaurant_id)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_order_item_modifiers_restaurant ON public.order_item_modifiers (restaurant_id)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_staff_devices_restaurant ON public.staff_devices (restaurant_id)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_zatca_credentials_restaurant ON public.zatca_credentials (restaurant_id)';

    RAISE NOTICE 'RLS batch 3: % tables enabled, forced and policied', v_enabled;
END
$$;

-- Rollback for Stage E Phase 16 batch 3 (database/97_rls_batch3.sql).
-- Not registered in migrate.sh. Disables RLS and drops the policy on the
-- 18 batch-3 tables. Indexes are left in place (harmless).

DO $$
DECLARE
    t text;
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
BEGIN
    FOREACH t IN ARRAY v_tables LOOP
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', t);
        EXECUTE format('ALTER TABLE public.%I NO FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', t);
    END LOOP;
    RAISE NOTICE 'RLS batch 3 rolled back: % tables', array_length(v_tables, 1);
END
$$;

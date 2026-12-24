-- Rollback for Stage E Phase 16 batch 4 (database/98_rls_batch4.sql).
-- Not registered in migrate.sh. Disables RLS and drops the policy on the
-- 22 batch-4 tables and restaurants. Indexes are left in place (harmless).

DO $$
DECLARE
    t text;
    v_tables text[] := ARRAY[
        'branches',
        'cash_movements',
        'checklist_items',
        'checklist_run_items',
        'checklist_runs',
        'checklists',
        'mfa_recovery_codes',
        'order_item_status_log',
        'order_items',
        'order_status_log',
        'orders',
        'payments',
        'print_jobs',
        'refunds',
        'refresh_tokens',
        'service_requests',
        'shifts',
        'staff',
        'table_reservations',
        'tables',
        'invoice_sequences',
        'invoice_submissions'
    ];
BEGIN
    FOREACH t IN ARRAY v_tables LOOP
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', t);
        EXECUTE format('ALTER TABLE public.%I NO FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', t);
    END LOOP;
    -- Tenant root.
    DROP POLICY IF EXISTS tenant_isolation ON public.restaurants;
    ALTER TABLE public.restaurants NO FORCE ROW LEVEL SECURITY;
    ALTER TABLE public.restaurants DISABLE ROW LEVEL SECURITY;
    RAISE NOTICE 'RLS batch 4 rolled back: % tables + restaurants', array_length(v_tables, 1);
END
$$;

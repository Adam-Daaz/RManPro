-- Rollback for database/95_rls_batch1.sql (Stage E Phase 15, batch 1).
-- Not registered in database/migrate.sh. Run by hand as the owner role:
--   psql "$DATABASE_URL_MIGRATE" -f database/rollback/disable_rls_batch1.sql
-- Disables RLS and drops the tenant policy on the 15 batch 1 tables.

DO $$
DECLARE
    t        text;
    v_tables text[] := ARRAY[
        'menu_items',
        'menu_item_modifier_groups',
        'modifier_groups',
        'modifiers',
        'combo_components',
        'production_units',
        'cancel_reasons',
        'categories',
        'audit_log',
        'alert_log',
        'error_log',
        'email_schedules',
        'ops_mail_log',
        'budgets',
        'daily_expenses'
    ];
BEGIN
    FOREACH t IN ARRAY v_tables LOOP
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', t);
        EXECUTE format('ALTER TABLE public.%I NO FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', t);
    END LOOP;
    RAISE NOTICE 'RLS batch 1 rollback: % tables disabled', array_length(v_tables, 1);
END
$$;

-- Stage E — Phase 15, batch 1: Row-Level Security on low-traffic admin tables.
--
-- Tables (15): menu and modifiers (menu_items, menu_item_modifier_groups,
-- modifier_groups, modifiers, combo_components), production_units,
-- cancel_reasons, categories, audit_log, alert_log, error_log,
-- email_schedules, ops_mail_log, budgets, daily_expenses.
--
-- Policy shape (same for every table):
--   FOR ALL
--   USING      (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid)
--   WITH CHECK (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid)
-- plus ENABLE ROW LEVEL SECURITY and FORCE ROW LEVEL SECURITY.
--
-- With no tenant setting (or an empty one), the expression is NULL and no row
-- matches. rman_system bypasses RLS; rman_app is subject to it.
--
-- Rollback: run database/rollback/disable_rls_batch1.sql (not part of
-- migrate.sh). It disables RLS and drops the policy on these 15 tables.
-- Re-running this file is safe.

DO $$
DECLARE
    t       text;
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
    v_tenant text := 'NULLIF(current_setting(''app.restaurant_id'', true), '''')::uuid';
    v_enabled int;
BEGIN
    FOREACH t IN ARRAY v_tables LOOP
        IF NOT EXISTS (
            SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = t
               AND column_name = 'restaurant_id'
        ) THEN
            RAISE EXCEPTION 'RLS batch 1: table % has no restaurant_id column', t;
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
        RAISE EXCEPTION 'RLS batch 1: expected % tables with RLS enabled and forced, found %',
            array_length(v_tables, 1), v_enabled;
    END IF;

    RAISE NOTICE 'RLS batch 1: % tables enabled, forced and policied', v_enabled;
END
$$;

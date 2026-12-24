-- Stage E — Phase 16, batch 4: Row-Level Security on the remaining high-traffic
-- tables: orders, payments, invoices, print, shifts, tables, reservations,
-- service requests, checklists, staff, refresh tokens, MFA, branches, plus
-- restaurants itself (tenant root: id = current tenant).
--
-- Tables (22): branches, cash_movements, checklist_items, checklist_run_items,
-- checklist_runs, checklists, mfa_recovery_codes, order_item_status_log,
-- order_items, order_status_log, orders, payments, print_jobs, refunds,
-- refresh_tokens, service_requests, shifts, staff, table_reservations, tables,
-- invoice_sequences, invoice_submissions.
-- Plus restaurants (tenant root) with policy id = current tenant.
--
-- Policy shape for the 22 tables (same as previous batches):
--   FOR ALL
--   USING      (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid)
--   WITH CHECK (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid)
-- Policy shape for restaurants (tenant root):
--   FOR ALL
--   USING      (id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid)
--   WITH CHECK (id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid)
--
-- Rollback: run database/rollback/disable_rls_batch4.sql (not part of
-- migrate.sh). Re-running this file is safe.

DO $$
DECLARE
    t        text;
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
    v_tenant text := 'NULLIF(current_setting(''app.restaurant_id'', true), '''')::uuid';
    v_enabled int;
    v_root int;
BEGIN
    FOREACH t IN ARRAY v_tables LOOP
        IF NOT EXISTS (
            SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = t
               AND column_name = 'restaurant_id'
        ) THEN
            RAISE EXCEPTION 'RLS batch 4: table % has no restaurant_id column', t;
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
        RAISE EXCEPTION 'RLS batch 4: expected % tables with RLS enabled and forced, found %',
            array_length(v_tables, 1), v_enabled;
    END IF;

    -- Tenant root: restaurants (id = current tenant).
    ALTER TABLE public.restaurants ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.restaurants FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS tenant_isolation ON public.restaurants;
    CREATE POLICY tenant_isolation ON public.restaurants FOR ALL
        USING (id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid)
        WITH CHECK (id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid);

    SELECT count(*) INTO v_root
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = 'restaurants'
       AND c.relrowsecurity AND c.relforcerowsecurity;
    IF v_root <> 1 THEN
        RAISE EXCEPTION 'RLS batch 4: restaurants RLS not enabled/forced';
    END IF;

    -- Indexes: restaurant_id leads an index on tables that lacked one.
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_checklists_restaurant ON public.checklists (restaurant_id)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_invoice_sequences_restaurant ON public.invoice_sequences (restaurant_id)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_refresh_tokens_restaurant ON public.refresh_tokens (restaurant_id)';

    RAISE NOTICE 'RLS batch 4: % tables + restaurants enabled, forced and policied', v_enabled;
END
$$;

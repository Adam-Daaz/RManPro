-- ============================================================================
-- RMan — 57_order_status_log_source_recall.sql
-- Allow the KDS recall source in order_status_log.
-- The original inline CHECK only listed pos, kds, driver, system, offline_sync.
-- ============================================================================

DO $$
DECLARE
    c RECORD;
BEGIN
    FOR c IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'order_status_log'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%source%'
    LOOP
        EXECUTE format('ALTER TABLE order_status_log DROP CONSTRAINT %I', c.conname);
    END LOOP;
END $$;

ALTER TABLE order_status_log
    ADD CONSTRAINT order_status_log_source_check
    CHECK (source IN ('pos', 'kds', 'kds_recall', 'driver', 'system', 'offline_sync'));

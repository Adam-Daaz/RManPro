-- 103_tenant_purge_log.sql — record of permanent tenant purges.
--
-- The log is global (no restaurant_id column, no FK) because the restaurant
-- row is deleted in the same transaction. It keeps who approved the purge,
-- where the backup file is, and how many rows each table lost.

CREATE TABLE IF NOT EXISTS tenant_purge_log (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    purged_restaurant_id UUID        NOT NULL,
    restaurant_name      TEXT,
    approved_by          TEXT        NOT NULL,
    backup_file          TEXT        NOT NULL,
    deleted_counts       JSONB       NOT NULL DEFAULT '{}'::jsonb,
    purged_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tenant_purge_log_purged_at
    ON tenant_purge_log (purged_at DESC);

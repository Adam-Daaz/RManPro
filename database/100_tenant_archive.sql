-- 100_tenant_archive.sql — tenant archive/soft-delete lifecycle

ALTER TABLE restaurants
    ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_restaurants_archived_at ON restaurants (archived_at);

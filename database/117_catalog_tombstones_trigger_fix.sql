-- 117: fix record_catalog_deletion to skip tombstone when restaurant is purged.
--
-- Migration 116 originally inserted a tombstone unconditionally on every hard
-- delete. When a whole restaurant is purged, the trigger fires for each deleted
-- menu item/category, but the restaurant row is already gone, so the tombstone
-- would reference a non-existent restaurant. Skip in that case.
--
-- Idempotent: CREATE OR REPLACE FUNCTION, safe to re-run.

CREATE OR REPLACE FUNCTION record_catalog_deletion()
RETURNS trigger AS $$
BEGIN
    -- Skip when the whole restaurant is being purged: the tombstone would
    -- reference a row that no longer exists.
    IF NOT EXISTS (SELECT 1 FROM restaurants WHERE id = OLD.restaurant_id) THEN
        RETURN OLD;
    END IF;
    INSERT INTO catalog_deletions (restaurant_id, table_name, row_id, deleted_at)
    VALUES (OLD.restaurant_id, TG_TABLE_NAME, OLD.id, now());
    RETURN OLD;
END;
$$ LANGUAGE plpgsql;

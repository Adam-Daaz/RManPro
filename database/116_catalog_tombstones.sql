-- 116: tombstones for hard-deleted catalog rows.
--
-- Soft-deleted rows reach the till through the sync delta as is_active = false.
-- Hard-deleted rows (demo reset, tenant purge, direct DELETE) never appear in
-- the delta, so a device cache could keep selling them. This table records
-- every hard delete of a menu item or category, and the sync endpoint sends
-- the ids in `deleted_items` so the cache drops them.

CREATE TABLE IF NOT EXISTS catalog_deletions (
    id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    table_name    TEXT        NOT NULL,
    row_id        UUID        NOT NULL,
    deleted_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_catalog_deletions_restaurant_time
    ON catalog_deletions (restaurant_id, deleted_at);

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

DROP TRIGGER IF EXISTS trg_menu_items_deletion ON menu_items;
CREATE TRIGGER trg_menu_items_deletion
    AFTER DELETE ON menu_items
    FOR EACH ROW EXECUTE FUNCTION record_catalog_deletion();

DROP TRIGGER IF EXISTS trg_categories_deletion ON categories;
CREATE TRIGGER trg_categories_deletion
    AFTER DELETE ON categories
    FOR EACH ROW EXECUTE FUNCTION record_catalog_deletion();

-- Tenant isolation, matching the rest of the catalog tables.
ALTER TABLE catalog_deletions ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_deletions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON catalog_deletions;
CREATE POLICY tenant_isolation ON catalog_deletions FOR ALL
    USING (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid)
    WITH CHECK (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid);

-- ============================================================================
-- RMan — 65_raw_materials_model.sql
-- Phase 1: raw-materials data model (categories + material type/status/estimate).
-- ============================================================================

-- Categories for raw materials.
CREATE TABLE IF NOT EXISTS inventory_categories (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    name          TEXT        NOT NULL,
    material_type TEXT        NOT NULL DEFAULT 'food'
                  CHECK (material_type IN ('food', 'packaging')),
    sort_order    INTEGER     NOT NULL DEFAULT 0,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT inventory_categories_unique_name UNIQUE (restaurant_id, material_type, name)
);

CREATE INDEX IF NOT EXISTS idx_inventory_categories_restaurant
  ON inventory_categories (restaurant_id, material_type, sort_order, name);

-- Extend inventory_items.
ALTER TABLE inventory_items
  ADD COLUMN IF NOT EXISTS material_type TEXT NOT NULL DEFAULT 'food'
    CHECK (material_type IN ('food', 'packaging')),
  ADD COLUMN IF NOT EXISTS category_id UUID REFERENCES inventory_categories (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'archived', 'suspended')),
  ADD COLUMN IF NOT EXISTS estimated_monthly_usage NUMERIC(12, 3);

-- Backfill status from is_active.
UPDATE inventory_items SET status = CASE WHEN is_active THEN 'active' ELSE 'archived' END
 WHERE status IS NULL OR status = 'active';

-- Keep is_active in sync with status.
CREATE OR REPLACE FUNCTION sync_inventory_item_active() RETURNS trigger AS $$
BEGIN
  NEW.is_active := (NEW.status = 'active');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_inventory_items_sync_active ON inventory_items;
CREATE TRIGGER trg_inventory_items_sync_active
  BEFORE INSERT OR UPDATE ON inventory_items
  FOR EACH ROW EXECUTE FUNCTION sync_inventory_item_active();

CREATE INDEX IF NOT EXISTS idx_inventory_items_material_type
  ON inventory_items (restaurant_id, material_type, status);

CREATE INDEX IF NOT EXISTS idx_inventory_items_category
  ON inventory_items (category_id);

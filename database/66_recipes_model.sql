-- ============================================================================
-- RMan — 66_recipes_model.sql
-- Phase 2: recipe costing model (sold vs prep, status).
-- ============================================================================

ALTER TABLE menu_items
  ADD COLUMN IF NOT EXISTS recipe_type TEXT NOT NULL DEFAULT 'sold'
    CHECK (recipe_type IN ('sold', 'prep')),
  ADD COLUMN IF NOT EXISTS recipe_status TEXT NOT NULL DEFAULT 'active'
    CHECK (recipe_status IN ('active', 'archived', 'suspended'));

-- Allow prep recipes without a menu category.
ALTER TABLE menu_items
  ALTER COLUMN category_id DROP NOT NULL;

CREATE INDEX IF NOT EXISTS idx_menu_items_recipe_type
  ON menu_items (restaurant_id, recipe_type, recipe_status);

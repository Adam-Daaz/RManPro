-- ============================================================================
-- RMan — 68_recipes_page.sql
-- Recipes page: separate recipes + recipe_lines tables, recipe_categories with
-- default seed, and the paused status value.
-- ============================================================================

CREATE TABLE IF NOT EXISTS recipe_categories (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    name          TEXT        NOT NULL,
    kind          TEXT        NOT NULL DEFAULT 'dish'
                  CHECK (kind IN ('dish', 'prep', 'basic_prep')),
    is_sellable   BOOLEAN     NOT NULL DEFAULT TRUE,
    sort_order    INTEGER     NOT NULL DEFAULT 0,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT recipe_categories_unique_name UNIQUE (restaurant_id, name)
);

CREATE INDEX IF NOT EXISTS idx_recipe_categories_restaurant
  ON recipe_categories (restaurant_id, sort_order, name);

-- Default categories for every existing restaurant.
INSERT INTO recipe_categories (restaurant_id, name, kind, is_sellable, sort_order)
SELECT r.id, v.name, v.kind, v.is_sellable, v.sort_order
  FROM restaurants r
 CROSS JOIN (VALUES
   ('وجبات رئيسية', 'dish', TRUE, 1),
   ('مشروبات', 'dish', TRUE, 2),
   ('مقبلات', 'dish', TRUE, 3),
   ('حلويات', 'dish', TRUE, 4),
   ('إضافات', 'dish', FALSE, 5),
   ('تحضيرات', 'prep', TRUE, 6),
   ('تحضيرات أساسية', 'basic_prep', TRUE, 7)
 ) AS v(name, kind, is_sellable, sort_order)
ON CONFLICT (restaurant_id, name) DO NOTHING;

CREATE TABLE IF NOT EXISTS recipes (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id     UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    recipe_category_id UUID       NOT NULL REFERENCES recipe_categories (id) ON DELETE RESTRICT,
    name              TEXT        NOT NULL,
    name_en           TEXT,
    description       TEXT,
    code              TEXT,
    price             NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (price >= 0),
    waste_rate_pct    NUMERIC(5, 2)  NOT NULL DEFAULT 0 CHECK (waste_rate_pct >= 0 AND waste_rate_pct <= 100),
    extra_labor       NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (extra_labor >= 0),
    extra_packaging   NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (extra_packaging >= 0),
    extra_overhead    NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (extra_overhead >= 0),
    portion_mode      TEXT        NOT NULL DEFAULT 'count' CHECK (portion_mode IN ('count', 'weight', 'volume')),
    servings_per_batch NUMERIC(12, 3) DEFAULT 1 CHECK (servings_per_batch IS NULL OR servings_per_batch >= 0),
    portion_size      NUMERIC(12, 3) CHECK (portion_size IS NULL OR portion_size >= 0),
    output_qty        NUMERIC(12, 3) CHECK (output_qty IS NULL OR output_qty >= 0),
    output_unit       TEXT        CHECK (output_unit IS NULL OR output_unit IN ('g', 'ml')),
    mix_weight_pct    NUMERIC(6, 2) NOT NULL DEFAULT 0 CHECK (mix_weight_pct >= 0 AND mix_weight_pct <= 100),
    fc_target         NUMERIC(6, 2) CHECK (fc_target IS NULL OR (fc_target > 0 AND fc_target <= 100)),
    tc_target         NUMERIC(6, 2) CHECK (tc_target IS NULL OR (tc_target > 0 AND tc_target <= 100)),
    sold_standalone   BOOLEAN     NOT NULL DEFAULT TRUE,
    status            TEXT        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'archived')),
    sort_order        INTEGER     NOT NULL DEFAULT 0,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_recipes_restaurant_name
  ON recipes (restaurant_id, LOWER(name));
CREATE INDEX IF NOT EXISTS idx_recipes_restaurant_status
  ON recipes (restaurant_id, status, recipe_category_id);

CREATE TABLE IF NOT EXISTS recipe_lines (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    recipe_id     UUID        NOT NULL REFERENCES recipes (id) ON DELETE CASCADE,
    material_id   UUID        REFERENCES inventory_items (id) ON DELETE RESTRICT,
    sub_recipe_id UUID        REFERENCES recipes (id) ON DELETE RESTRICT,
    group_type    TEXT        NOT NULL DEFAULT 'food' CHECK (group_type IN ('food', 'pack')),
    qty           NUMERIC(12, 4) NOT NULL CHECK (qty > 0),
    sort_order    INTEGER     NOT NULL DEFAULT 0,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT recipe_lines_one_component
      CHECK ((material_id IS NOT NULL) <> (sub_recipe_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_recipe_lines_recipe
  ON recipe_lines (recipe_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_recipe_lines_material
  ON recipe_lines (material_id) WHERE material_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_recipe_lines_sub_recipe
  ON recipe_lines (sub_recipe_id) WHERE sub_recipe_id IS NOT NULL;

-- The recipe status value is paused (not suspended). Keep old menu_items
-- recipe rows consistent as well.
ALTER TABLE menu_items DROP CONSTRAINT IF EXISTS menu_items_recipe_status_check;
UPDATE menu_items SET recipe_status = 'paused' WHERE recipe_status = 'suspended';
ALTER TABLE menu_items
  ADD CONSTRAINT menu_items_recipe_status_check
  CHECK (recipe_status IN ('active', 'archived', 'paused'));

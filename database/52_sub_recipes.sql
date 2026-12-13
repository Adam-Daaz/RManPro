-- ============================================================================
-- RMan — 52_sub_recipes.sql
-- Sub-recipes: a menu item can be an ingredient line of another menu item.
-- Cost is resolved recursively with a cycle guard.
-- ============================================================================

-- An ingredient line now points at either a stock item or another menu item.
ALTER TABLE inventory_usage
  ALTER COLUMN inventory_item_id DROP NOT NULL;

ALTER TABLE inventory_usage
  ADD COLUMN IF NOT EXISTS sub_menu_item_id UUID REFERENCES menu_items (id) ON DELETE CASCADE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_usage_target_present') THEN
    ALTER TABLE inventory_usage DROP CONSTRAINT inventory_usage_target_present;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_usage_one_component') THEN
    ALTER TABLE inventory_usage
      ADD CONSTRAINT inventory_usage_one_component
      CHECK ((inventory_item_id IS NOT NULL) <> (sub_menu_item_id IS NOT NULL));
  END IF;
  ALTER TABLE inventory_usage
    ADD CONSTRAINT inventory_usage_target_present
    CHECK (menu_item_id IS NOT NULL OR modifier_id IS NOT NULL);
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_inventory_usage_sub
  ON inventory_usage (menu_item_id, sub_menu_item_id)
  WHERE modifier_id IS NULL AND sub_menu_item_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_inventory_usage_sub
  ON inventory_usage (sub_menu_item_id) WHERE sub_menu_item_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- Recursive ingredient roll-up. A parent line with sub_menu_item_id expands
-- into every stock line of the child recipe. `path` stops a cycle: the row
-- that closes the loop is kept with cycle = TRUE and is never counted.
-- ----------------------------------------------------------------------------
DROP VIEW IF EXISTS v_menu_item_cost;

CREATE VIEW v_menu_item_cost AS
WITH RECURSIVE expl AS (
    SELECT u.restaurant_id,
           u.menu_item_id AS root_id,
           u.inventory_item_id,
           u.sub_menu_item_id,
           u.group_type,
           u.qty_per_unit::numeric AS qty,
           ARRAY[u.menu_item_id] AS path,
           FALSE AS cycle
      FROM inventory_usage u
     WHERE u.menu_item_id IS NOT NULL
    UNION ALL
    SELECT e.restaurant_id,
           e.root_id,
           u.inventory_item_id,
           u.sub_menu_item_id,
           CASE WHEN u.group_type = 'pack' THEN 'pack' ELSE e.group_type END,
           e.qty * u.qty_per_unit,
           e.path || u.menu_item_id,
           (u.menu_item_id = ANY(e.path))
      FROM expl e
      JOIN inventory_usage u
        ON u.menu_item_id = e.sub_menu_item_id
       AND u.restaurant_id = e.restaurant_id
     WHERE e.sub_menu_item_id IS NOT NULL
       AND NOT e.cycle
)
SELECT m.id AS menu_item_id,
       m.restaurant_id,
       COUNT(e.inventory_item_id) FILTER (WHERE NOT e.cycle)::int AS ingredient_count,
       COALESCE(SUM(CASE WHEN e.group_type = 'food' AND NOT e.cycle
                         THEN e.qty * COALESCE(i.unit_cost, 0) / NULLIF(i.yield_pct / 100.0, 0)
                         ELSE 0 END), 0)::numeric(12, 2) AS food_cost,
       COALESCE(SUM(CASE WHEN e.group_type = 'pack' AND NOT e.cycle
                         THEN e.qty * COALESCE(i.unit_cost, 0) / NULLIF(i.yield_pct / 100.0, 0)
                         ELSE 0 END), 0)::numeric(12, 2) AS pack_cost,
       COALESCE(SUM(CASE WHEN NOT e.cycle
                         THEN e.qty * COALESCE(i.unit_cost, 0) / NULLIF(i.yield_pct / 100.0, 0)
                         ELSE 0 END), 0)::numeric(12, 2) AS ingredient_cost,
       COALESCE(BOOL_OR(e.cycle), FALSE) AS has_cycle
  FROM menu_items m
  LEFT JOIN expl e ON e.root_id = m.id
  LEFT JOIN inventory_items i ON i.id = e.inventory_item_id
 GROUP BY m.id, m.restaurant_id;

-- ----------------------------------------------------------------------------
-- Inventory deduction on confirmation must also expand sub-recipes.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION deduct_inventory_on_confirm() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
    -- Not `r`: that name is the recursive CTE alias, and PostgreSQL then reads
    -- the CTE reference as this unassigned RECORD.
    rec RECORD;
BEGIN
    FOR r IN
        WITH RECURSIVE req AS (
            SELECT oi.menu_item_id AS node,
                   u.inventory_item_id,
                   u.sub_menu_item_id,
                   u.qty_per_unit * oi.qty AS qty,
                   ARRAY[oi.menu_item_id] AS path
              FROM order_items oi
              JOIN inventory_usage u
                ON u.menu_item_id = oi.menu_item_id
               AND u.restaurant_id = NEW.restaurant_id
             WHERE oi.order_id = NEW.id
               AND oi.status <> 'cancelled'
            UNION ALL
            SELECT u.menu_item_id,
                   u.inventory_item_id,
                   u.sub_menu_item_id,
                   req.qty * u.qty_per_unit,
                   req.path || u.menu_item_id
              FROM req
              JOIN inventory_usage u
                ON u.menu_item_id = req.sub_menu_item_id
               AND u.restaurant_id = NEW.restaurant_id
             WHERE req.sub_menu_item_id IS NOT NULL
               AND NOT (u.menu_item_id = ANY(req.path))
        )
        SELECT inventory_item_id, SUM(qty) AS used
          FROM req
         WHERE inventory_item_id IS NOT NULL
         GROUP BY inventory_item_id
    LOOP
        UPDATE inventory_items
           SET quantity = quantity - rec.used
         WHERE id = rec.inventory_item_id;

        INSERT INTO inventory_transactions
            (restaurant_id, inventory_item_id, type, qty_change, qty_after, order_id, staff_id)
        SELECT NEW.restaurant_id, rec.inventory_item_id, 'usage', -rec.used,
               ii.quantity, NEW.id, NEW.created_by
          FROM inventory_items ii
         WHERE ii.id = rec.inventory_item_id;
    END LOOP;

    RETURN NULL;
END;
$$;

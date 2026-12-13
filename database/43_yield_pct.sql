-- ============================================================================
-- RMan — 43_yield_pct.sql
-- Prep waste on raw materials (yield target).
-- yield_pct default 100 (no loss). Effective unit cost = unit_cost / (yield_pct/100).
-- Applied in v_menu_item_cost so recipe food cost reflects yield loss.
-- ============================================================================

ALTER TABLE inventory_items
  ADD COLUMN IF NOT EXISTS yield_pct NUMERIC(5, 2) NOT NULL DEFAULT 100;

-- Guard: yield must be between 1 and 100.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_inventory_items_yield_pct'
  ) THEN
    ALTER TABLE inventory_items
      ADD CONSTRAINT chk_inventory_items_yield_pct
      CHECK (yield_pct > 0 AND yield_pct <= 100);
  END IF;
END $$;

-- Update the cost view to use effective unit cost (account for yield loss).
CREATE OR REPLACE VIEW v_menu_item_cost AS
SELECT m.id AS menu_item_id,
       m.restaurant_id,
       COUNT(u.id)::int AS ingredient_count,
       COALESCE(SUM(u.qty_per_unit * COALESCE(i.unit_cost, 0) / NULLIF(i.yield_pct / 100.0, 0)), 0)::numeric(12, 2) AS ingredient_cost
  FROM menu_items m
  LEFT JOIN inventory_usage u ON u.menu_item_id = m.id
  LEFT JOIN inventory_items i ON i.id = u.inventory_item_id
 GROUP BY m.id, m.restaurant_id;

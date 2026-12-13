-- ============================================================================
-- RMan — 47_view_cost_breakdown.sql
-- Update v_menu_item_cost to split food vs packaging ingredient costs.
-- ============================================================================

DROP VIEW IF EXISTS v_menu_item_cost;

CREATE VIEW v_menu_item_cost AS
SELECT m.id AS menu_item_id,
       m.restaurant_id,
       COUNT(u.id)::int AS ingredient_count,
       COALESCE(SUM(CASE WHEN u.group_type = 'food' THEN u.qty_per_unit * COALESCE(i.unit_cost, 0) / NULLIF(i.yield_pct / 100.0, 0) ELSE 0 END), 0)::numeric(12, 2) AS food_cost,
       COALESCE(SUM(CASE WHEN u.group_type = 'pack' THEN u.qty_per_unit * COALESCE(i.unit_cost, 0) / NULLIF(i.yield_pct / 100.0, 0) ELSE 0 END), 0)::numeric(12, 2) AS pack_cost,
       COALESCE(SUM(u.qty_per_unit * COALESCE(i.unit_cost, 0) / NULLIF(i.yield_pct / 100.0, 0)), 0)::numeric(12, 2) AS ingredient_cost
  FROM menu_items m
  LEFT JOIN inventory_usage u ON u.menu_item_id = m.id
  LEFT JOIN inventory_items i ON i.id = u.inventory_item_id
 GROUP BY m.id, m.restaurant_id;

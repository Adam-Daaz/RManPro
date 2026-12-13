-- Ingredient-based plate cost: sum of every linked ingredient at its unit cost.
-- Items with no recipe keep menu_items.cost as their fallback.
CREATE OR REPLACE VIEW v_menu_item_cost AS
SELECT m.id AS menu_item_id,
       m.restaurant_id,
       COUNT(u.id)::int AS ingredient_count,
       COALESCE(SUM(u.qty_per_unit * COALESCE(i.unit_cost, 0)), 0)::numeric(12, 2) AS ingredient_cost
  FROM menu_items m
  LEFT JOIN inventory_usage u ON u.menu_item_id = m.id
  LEFT JOIN inventory_items i ON i.id = u.inventory_item_id
 GROUP BY m.id, m.restaurant_id;

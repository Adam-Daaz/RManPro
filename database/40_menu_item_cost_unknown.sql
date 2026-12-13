-- Ingredient-based plate cost, with an honest answer for unknown prices.
--
-- When one linked ingredient has no unit cost, the sum is not a cheaper plate:
-- it is an unknown cost that looks like zero. In that case ingredient_cost is
-- NULL, and every caller falls back to the fixed menu_items.cost.
-- Items with no recipe keep menu_items.cost as their fallback.
CREATE OR REPLACE VIEW v_menu_item_cost AS
SELECT m.id AS menu_item_id,
       m.restaurant_id,
       COUNT(u.id)::int AS ingredient_count,
       (CASE
          WHEN COUNT(*) FILTER (WHERE u.id IS NOT NULL AND i.unit_cost IS NULL) > 0 THEN NULL
          ELSE COALESCE(SUM(u.qty_per_unit * i.unit_cost), 0)
        END)::numeric(12, 2) AS ingredient_cost
  FROM menu_items m
  LEFT JOIN inventory_usage u ON u.menu_item_id = m.id
  LEFT JOIN inventory_items i ON i.id = u.inventory_item_id
 GROUP BY m.id, m.restaurant_id;

-- ============================================================================
-- RMan — 54_unit_cost_conversion.sql
-- Item 11: unit_cost is the price of one purchase unit. Divide by
-- conversion_factor to get the cost of one usage unit, e.g. 1 kg costs 5.00
-- and holds 1000 g, so one gram costs 0.005.
-- ============================================================================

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
                         THEN e.qty * COALESCE(i.unit_cost, 0)
                              / NULLIF(i.conversion_factor, 0)
                              / NULLIF(i.yield_pct / 100.0, 0)
                         ELSE 0 END), 0)::numeric(12, 2) AS food_cost,
       COALESCE(SUM(CASE WHEN e.group_type = 'pack' AND NOT e.cycle
                         THEN e.qty * COALESCE(i.unit_cost, 0)
                              / NULLIF(i.conversion_factor, 0)
                              / NULLIF(i.yield_pct / 100.0, 0)
                         ELSE 0 END), 0)::numeric(12, 2) AS pack_cost,
       COALESCE(SUM(CASE WHEN NOT e.cycle
                         THEN e.qty * COALESCE(i.unit_cost, 0)
                              / NULLIF(i.conversion_factor, 0)
                              / NULLIF(i.yield_pct / 100.0, 0)
                         ELSE 0 END), 0)::numeric(12, 2) AS ingredient_cost,
       COALESCE(BOOL_OR(e.cycle), FALSE) AS has_cycle
  FROM menu_items m
  LEFT JOIN expl e ON e.root_id = m.id
  LEFT JOIN inventory_items i ON i.id = e.inventory_item_id
 GROUP BY m.id, m.restaurant_id;

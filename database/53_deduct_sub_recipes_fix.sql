-- ============================================================================
-- RMan — 53_deduct_sub_recipes_fix.sql
-- Fix the confirm trigger from 52: the loop variable `r` had the same name as
-- the recursive CTE alias, so PostgreSQL read it as an unassigned RECORD and
-- every confirm failed with "record r is not assigned yet".
-- ============================================================================

CREATE OR REPLACE FUNCTION deduct_inventory_on_confirm() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
    rec RECORD;
BEGIN
    FOR rec IN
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

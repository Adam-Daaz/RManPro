-- RMan — 64_inventory_lots_fix.sql
-- The lot-sync trigger from 63 overwrote aggregate stock with the sum of lots,
-- which broke items that had stock but no lots (direct inserts, tests).
-- Stock is maintained by recordMovement/expireLots directly; lots stay parallel.

DROP TRIGGER IF EXISTS trg_inventory_lots_sync_stock ON inventory_lots;

-- Recreate item-init trigger so a new item with opening quantity also gets a lot.
CREATE OR REPLACE FUNCTION inventory_item_init_stock() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
    v_branch UUID;
BEGIN
    v_branch := COALESCE(NEW.branch_id, inventory_default_branch_id(NEW.restaurant_id));
    IF v_branch IS NULL THEN
        RETURN NEW;
    END IF;
    INSERT INTO inventory_stock
        (restaurant_id, inventory_item_id, branch_id, quantity, min_quantity)
    VALUES
        (NEW.restaurant_id, NEW.id, v_branch, NEW.quantity, NEW.min_quantity)
    ON CONFLICT (inventory_item_id, branch_id) DO NOTHING;

    IF NEW.quantity > 0 THEN
        INSERT INTO inventory_lots
            (restaurant_id, inventory_item_id, branch_id, batch_no, expiry_date,
             received_qty, remaining_qty, unit_cost)
        VALUES
            (NEW.restaurant_id, NEW.id, v_branch, NEW.batch_no, NEW.expiry_date,
             NEW.quantity, NEW.quantity, NEW.unit_cost);
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_inventory_items_init_stock ON inventory_items;
CREATE TRIGGER trg_inventory_items_init_stock
    AFTER INSERT ON inventory_items
    FOR EACH ROW EXECUTE FUNCTION inventory_item_init_stock();

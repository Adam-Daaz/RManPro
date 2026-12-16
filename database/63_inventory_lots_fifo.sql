-- ============================================================================
-- RMan — 63_inventory_lots_fifo.sql
-- Phase: per-batch (lot) tracking with expiry, FIFO consumption and expiry waste.
--
-- inventory_stock stays the aggregate per item/branch. inventory_lots tracks the
-- remaining quantity of each received batch so consumption can prefer the
-- earliest-expiring batch (FIFO) and expired batches can be wasted.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) inventory_lots table
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS inventory_lots (
    id                    UUID           PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id         UUID           NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    inventory_item_id     UUID           NOT NULL,
    branch_id             UUID           NOT NULL,
    batch_no              TEXT,
    expiry_date           DATE,
    received_qty          NUMERIC(12, 3) NOT NULL CHECK (received_qty > 0),
    remaining_qty         NUMERIC(12, 3) NOT NULL CHECK (remaining_qty >= 0),
    unit_cost             NUMERIC(12, 4),
    purchase_order_item_id UUID           REFERENCES purchase_order_items (id) ON DELETE SET NULL,
    created_at            TIMESTAMPTZ    NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ    NOT NULL DEFAULT now(),
    CONSTRAINT inventory_lots_item_fk
        FOREIGN KEY (inventory_item_id, restaurant_id)
        REFERENCES inventory_items (id, restaurant_id) ON DELETE CASCADE,
    CONSTRAINT inventory_lots_branch_fk
        FOREIGN KEY (branch_id, restaurant_id)
        REFERENCES branches (id, restaurant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_inventory_lots_item_branch
    ON inventory_lots (restaurant_id, inventory_item_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_inventory_lots_expiry
    ON inventory_lots (restaurant_id, expiry_date)
    WHERE remaining_qty > 0;
CREATE INDEX IF NOT EXISTS idx_inventory_lots_fifo
    ON inventory_lots (inventory_item_id, branch_id, expiry_date NULLS LAST, created_at);

DROP TRIGGER IF EXISTS trg_inventory_lots_updated_at ON inventory_lots;
CREATE TRIGGER trg_inventory_lots_updated_at
    BEFORE UPDATE ON inventory_lots
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- 2) Backfill one lot per existing branch stock row (no expiry granularity)
-- ----------------------------------------------------------------------------
INSERT INTO inventory_lots
    (restaurant_id, inventory_item_id, branch_id, batch_no, expiry_date,
     received_qty, remaining_qty, unit_cost)
SELECT s.restaurant_id,
       s.inventory_item_id,
       s.branch_id,
       i.batch_no,
       i.expiry_date,
       s.quantity,
       s.quantity,
       i.unit_cost
  FROM inventory_stock s
  JOIN inventory_items i
    ON i.id = s.inventory_item_id AND i.restaurant_id = s.restaurant_id
 WHERE s.quantity > 0
ON CONFLICT DO NOTHING;

-- ----------------------------------------------------------------------------
-- 3) Keep inventory_stock.quantity = sum of lot remaining (transition support)
--    A trigger so any lot change refreshes the aggregate branch stock.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION sync_stock_from_lots() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
    v_item   UUID;
    v_branch UUID;
    v_total  NUMERIC(12, 3);
BEGIN
    IF TG_OP = 'DELETE' THEN
        v_item := OLD.inventory_item_id;
        v_branch := OLD.branch_id;
    ELSE
        v_item := NEW.inventory_item_id;
        v_branch := NEW.branch_id;
    END IF;
    SELECT COALESCE(SUM(remaining_qty), 0) INTO v_total
      FROM inventory_lots
     WHERE inventory_item_id = v_item AND branch_id = v_branch;
    -- Only adjust when lots exist for this pair; otherwise leave stock alone
    -- (legacy rows without lots keep their aggregate).
    IF EXISTS (
        SELECT 1 FROM inventory_lots
         WHERE inventory_item_id = v_item AND branch_id = v_branch
    ) THEN
        INSERT INTO inventory_stock (restaurant_id, inventory_item_id, branch_id, quantity, min_quantity)
        SELECT i.restaurant_id, v_item, v_branch, v_total, 0
          FROM inventory_items i
         WHERE i.id = v_item
        ON CONFLICT (inventory_item_id, branch_id) DO UPDATE
            SET quantity = EXCLUDED.quantity, updated_at = now();
    END IF;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_inventory_lots_sync_stock ON inventory_lots;
CREATE TRIGGER trg_inventory_lots_sync_stock
    AFTER INSERT OR UPDATE OF remaining_qty OR DELETE ON inventory_lots
    FOR EACH ROW EXECUTE FUNCTION sync_stock_from_lots();

-- ----------------------------------------------------------------------------
-- 4) Rewrite deduct_inventory_on_confirm to consume lots FIFO
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION deduct_inventory_on_confirm() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
    rec      RECORD;
    v_branch UUID;
    v_qty    NUMERIC(12, 3);
    v_lot    RECORD;
    v_take   NUMERIC(12, 3);
    v_need   NUMERIC(12, 3);
BEGIN
    v_branch := COALESCE(NEW.branch_id, inventory_default_branch_id(NEW.restaurant_id));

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
        v_qty := inventory_apply_stock_delta(rec.inventory_item_id, v_branch, -rec.used);

        -- FIFO consumption by expiry: earliest expiry first.
        v_need := rec.used;
        FOR v_lot IN
            SELECT id, remaining_qty
              FROM inventory_lots
             WHERE inventory_item_id = rec.inventory_item_id
               AND branch_id = v_branch
               AND remaining_qty > 0
             ORDER BY expiry_date ASC NULLS LAST, created_at ASC
             FOR UPDATE
        LOOP
            EXIT WHEN v_need <= 0;
            v_take := LEAST(v_lot.remaining_qty, v_need);
            UPDATE inventory_lots
               SET remaining_qty = remaining_qty - v_take,
                   updated_at = now()
             WHERE id = v_lot.id;
            v_need := v_need - v_take;
        END LOOP;

        INSERT INTO inventory_transactions
            (restaurant_id, inventory_item_id, type, qty_change, qty_after,
             order_id, staff_id, branch_id)
        VALUES
            (NEW.restaurant_id, rec.inventory_item_id, 'usage', -rec.used, v_qty,
             NEW.id, NEW.created_by, v_branch);
    END LOOP;

    RETURN NULL;
END;
$$;

-- ----------------------------------------------------------------------------
-- 5) Refund restock creates a new lot (expiry inherited from item)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION trg_refunds_apply() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
    r        RECORD;
    v_branch UUID;
    v_qty    NUMERIC(12, 3);
    v_expiry DATE;
    v_batch  TEXT;
    v_cost   NUMERIC(12, 4);
BEGIN
    IF NEW.status = 'approved' AND OLD.status IS DISTINCT FROM 'approved' AND NEW.restock THEN
        SELECT COALESCE(o.branch_id, inventory_default_branch_id(NEW.restaurant_id))
          INTO v_branch
          FROM orders o
         WHERE o.id = NEW.order_id;
        IF v_branch IS NULL THEN
            v_branch := inventory_default_branch_id(NEW.restaurant_id);
        END IF;

        FOR r IN
            SELECT u.inventory_item_id,
                   SUM(u.qty_per_unit * oi.qty) AS returned
              FROM order_items oi
              JOIN inventory_usage u ON u.menu_item_id = oi.menu_item_id
             WHERE oi.order_id = NEW.order_id
               AND oi.status <> 'cancelled'
             GROUP BY u.inventory_item_id
        LOOP
            v_qty := inventory_apply_stock_delta(r.inventory_item_id, v_branch, r.returned);

            SELECT expiry_date, batch_no, unit_cost
              INTO v_expiry, v_batch, v_cost
              FROM inventory_items
             WHERE id = r.inventory_item_id;

            INSERT INTO inventory_lots
                (restaurant_id, inventory_item_id, branch_id, batch_no, expiry_date,
                 received_qty, remaining_qty, unit_cost)
            VALUES
                (NEW.restaurant_id, r.inventory_item_id, v_branch, COALESCE(v_batch, 'refund'),
                 v_expiry, r.returned, r.returned, v_cost);

            INSERT INTO inventory_transactions
                (restaurant_id, inventory_item_id, type, qty_change, qty_after,
                 order_id, refund_id, staff_id, note, branch_id)
            VALUES
                (NEW.restaurant_id, r.inventory_item_id, 'refund_in', r.returned, v_qty,
                 NEW.order_id, NEW.id, NEW.approved_by, 'refund restock', v_branch);
        END LOOP;
    END IF;

    PERFORM recalc_order_payment_status(NEW.order_id);
    IF NEW.payment_id IS NOT NULL THEN
        PERFORM sync_payment_refund_status(NEW.payment_id);
    END IF;

    RETURN NULL;
END;
$$;

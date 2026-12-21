-- ============================================================================
-- RMan — 75_ledger_waste.sql
-- The cancel waste row must not look like a second stock deduction.
--
-- Before this migration cancel_order_item_inventory() wrote a 'waste' row with
-- qty_change = -wasted quantity. The materials were already deducted when the
-- order was confirmed, so the row changed no stock, yet any sum of qty_change
-- counted it as a second deduction and the stock rebuilt from the ledger drifted.
--
-- The rule now:
--   * SUM(qty_change) over an order's rows always equals the real change in
--     inventory_stock, in every cancel mode.
--   * The waste of a cancelled line is informational only: a new transaction
--     type 'cancel_waste' with qty_change = 0 and the quantity in the new
--     column informational_qty.
--   * The two sign constraints keep today's rules for every other type; only
--     'cancel_waste' may carry qty_change = 0, and only it may carry
--     informational_qty.
--   * inventory_waste_movements exposes waste_qty = ABS(qty_change) +
--     COALESCE(informational_qty, 0) for 'waste' and 'cancel_waste', so every
--     waste reader reports the same quantity as before this migration.
--
-- inventory_transactions has no append-only trigger (only the status logs do),
-- so the backfill below needs no purge flag.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1) New type and column
-- ---------------------------------------------------------------------------
ALTER TABLE inventory_transactions
    ADD COLUMN IF NOT EXISTS informational_qty NUMERIC(12, 3);

ALTER TABLE inventory_transactions
    DROP CONSTRAINT IF EXISTS inventory_transactions_informational_qty_check;
ALTER TABLE inventory_transactions
    ADD CONSTRAINT inventory_transactions_informational_qty_check
    CHECK (informational_qty IS NULL OR informational_qty > 0);

ALTER TABLE inventory_transactions
    DROP CONSTRAINT IF EXISTS inventory_transactions_type_check;
ALTER TABLE inventory_transactions
    ADD CONSTRAINT inventory_transactions_type_check
    CHECK (type IN ('purchase', 'usage', 'waste', 'adjustment', 'refund_in',
                    'count', 'transfer', 'opening', 'cancel_waste'));

-- The old rules must go before the backfill: they reject qty_change = 0.
ALTER TABLE inventory_transactions
    DROP CONSTRAINT IF EXISTS inventory_transactions_nonzero;
ALTER TABLE inventory_transactions
    DROP CONSTRAINT IF EXISTS inventory_transactions_sign_check;

-- ---------------------------------------------------------------------------
-- 2) Backfill: the old negative waste rows of a cancelled line
-- ---------------------------------------------------------------------------
UPDATE inventory_transactions
   SET type              = 'cancel_waste',
       informational_qty = ABS(qty_change),
       qty_change        = 0
 WHERE type = 'waste'
   AND qty_change < 0
   AND informational_qty IS NULL
   AND idempotency_key LIKE 'item_cancel:%:waste';

-- ---------------------------------------------------------------------------
-- 3) Constraints: every other type keeps today's rules
-- ---------------------------------------------------------------------------
ALTER TABLE inventory_transactions
    ADD CONSTRAINT inventory_transactions_nonzero
    CHECK (
        (type = 'cancel_waste' AND qty_change = 0 AND informational_qty IS NOT NULL)
        OR (type <> 'cancel_waste' AND qty_change <> 0 AND informational_qty IS NULL)
    );

ALTER TABLE inventory_transactions
    ADD CONSTRAINT inventory_transactions_sign_check
    CHECK (
        (type = 'cancel_waste' AND qty_change = 0 AND informational_qty > 0)
        OR (type IN ('purchase', 'refund_in', 'opening') AND qty_change > 0)
        OR (type IN ('usage', 'waste') AND qty_change < 0)
        OR (type IN ('adjustment', 'transfer', 'count') AND qty_change <> 0)
    );

-- ---------------------------------------------------------------------------
-- 4) One waste view for every reader
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW inventory_waste_movements AS
SELECT t.*,
       ABS(t.qty_change) + COALESCE(t.informational_qty, 0) AS waste_qty
  FROM inventory_transactions t
 WHERE t.type IN ('waste', 'cancel_waste');

-- ---------------------------------------------------------------------------
-- 5) Cancel a line: write the informational waste row
-- Same body as 71_item_status.sql, except the waste insert.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION cancel_order_item_inventory(
    p_restaurant_id UUID,
    p_order_item_id UUID,
    p_returned_qty  NUMERIC,
    p_mode          TEXT
) RETURNS NUMERIC AS $$
DECLARE
    v_item     RECORD;
    v_branch   UUID;
    v_qty      NUMERIC(10, 3);
    v_returned NUMERIC(10, 3);
    v_ratio    NUMERIC;
    v_full     NUMERIC(12, 3);
    v_back     NUMERIC(12, 3);
    v_waste    NUMERIC(12, 3);
    v_stock    NUMERIC(12, 3);
    v_expiry   DATE;
    v_batch    TEXT;
    v_cost     NUMERIC(12, 4);
    rec        RECORD;
BEGIN
    IF p_mode NOT IN ('keep', 'return', 'waste') THEN
        RAISE EXCEPTION 'invalid cancel mode: %', p_mode USING ERRCODE = 'check_violation';
    END IF;
    IF p_mode = 'keep' THEN
        RETURN 0;
    END IF;

    SELECT oi.id, oi.order_id, oi.qty, o.branch_id, o.created_by
      INTO v_item
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
     WHERE oi.id = p_order_item_id
       AND oi.restaurant_id = p_restaurant_id;
    IF NOT FOUND THEN
        RETURN 0;
    END IF;

    -- قبل التأكيد لم يُخصم شيء، فلا شيء يعود.
    IF NOT EXISTS (
        SELECT 1 FROM inventory_transactions
         WHERE restaurant_id = p_restaurant_id
           AND order_id = v_item.order_id
           AND type = 'usage'
    ) THEN
        RETURN 0;
    END IF;

    IF EXISTS (
        SELECT 1 FROM inventory_transactions
         WHERE restaurant_id = p_restaurant_id
           AND idempotency_key = 'item_cancel:' || p_order_item_id || ':return'
    ) THEN
        RETURN 0;
    END IF;

    v_branch := COALESCE(v_item.branch_id, inventory_default_branch_id(p_restaurant_id));
    v_qty := v_item.qty;
    -- A missing quantity means the whole line; waste returns nothing.
    v_returned := CASE
        WHEN p_mode = 'waste' THEN 0
        WHEN p_returned_qty IS NULL THEN v_qty
        ELSE LEAST(GREATEST(p_returned_qty, 0), v_qty)
    END;
    v_ratio := CASE WHEN v_qty > 0 THEN v_returned / v_qty ELSE 0 END;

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
               AND u.restaurant_id = p_restaurant_id
             WHERE oi.id = p_order_item_id
            UNION ALL
            SELECT u.menu_item_id,
                   u.inventory_item_id,
                   u.sub_menu_item_id,
                   req.qty * u.qty_per_unit,
                   req.path || u.menu_item_id
              FROM req
              JOIN inventory_usage u
                ON u.menu_item_id = req.sub_menu_item_id
               AND u.restaurant_id = p_restaurant_id
             WHERE req.sub_menu_item_id IS NOT NULL
               AND NOT (u.menu_item_id = ANY(req.path))
        )
        SELECT inventory_item_id, SUM(qty) AS qty
          FROM req
         WHERE inventory_item_id IS NOT NULL
         GROUP BY inventory_item_id
    LOOP
        v_full := ROUND(rec.qty, 3);
        IF v_full <= 0 THEN
            CONTINUE;
        END IF;
        v_back := ROUND(v_full * v_ratio, 3);
        v_waste := v_full - v_back;

        SELECT COALESCE(quantity, 0) INTO v_stock
          FROM inventory_stock
         WHERE inventory_item_id = rec.inventory_item_id AND branch_id = v_branch
         FOR UPDATE;
        v_stock := COALESCE(v_stock, 0);

        -- 1) إعادة الجزء المرتجع كدفعة جديدة.
        IF v_back > 0 THEN
            SELECT expiry_date, batch_no, unit_cost
              INTO v_expiry, v_batch, v_cost
              FROM inventory_items
             WHERE id = rec.inventory_item_id;
            INSERT INTO inventory_lots
                (restaurant_id, inventory_item_id, branch_id, batch_no, expiry_date,
                 received_qty, remaining_qty, unit_cost)
            VALUES
                (p_restaurant_id, rec.inventory_item_id, v_branch,
                 COALESCE(v_batch, 'item-cancel'), v_expiry, v_back, v_back, v_cost);
        END IF;

        -- 2) الرصيد النهائي: الرصيد السابق + الجزء المرتجع فقط.
        INSERT INTO inventory_stock (restaurant_id, inventory_item_id, branch_id, quantity)
        VALUES (p_restaurant_id, rec.inventory_item_id, v_branch, v_stock + v_back)
        ON CONFLICT (inventory_item_id, branch_id) DO UPDATE
            SET quantity = v_stock + v_back, updated_at = now();

        IF v_back > 0 THEN
            INSERT INTO inventory_transactions
                (restaurant_id, inventory_item_id, type, qty_change, qty_after,
                 order_id, staff_id, note, branch_id, idempotency_key)
            VALUES
                (p_restaurant_id, rec.inventory_item_id, 'refund_in', v_back, v_stock + v_back,
                 v_item.order_id, v_item.created_by, 'item cancel return', v_branch,
                 'item_cancel:' || p_order_item_id || ':return');
        END IF;

        -- 3) الجزء غير المرتجع هدر معلوماتي: qty_change = 0 حتى يبقى مجموع
        --    الحركات مساويًا لتغيّر المخزون، والكمية في informational_qty.
        IF v_waste > 0 THEN
            INSERT INTO inventory_transactions
                (restaurant_id, inventory_item_id, type, qty_change, informational_qty,
                 qty_after, order_id, staff_id, note, branch_id, idempotency_key)
            VALUES
                (p_restaurant_id, rec.inventory_item_id, 'cancel_waste', 0, v_waste,
                 v_stock + v_back,
                 v_item.order_id, v_item.created_by, 'item cancel waste', v_branch,
                 'item_cancel:' || p_order_item_id || ':waste');
        END IF;
    END LOOP;

    RETURN v_returned;
END;
$$ LANGUAGE plpgsql;

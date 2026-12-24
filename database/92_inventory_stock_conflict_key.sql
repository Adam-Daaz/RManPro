-- Phase 6 follow-up: migration 91 changed the inventory_stock primary key to
-- (restaurant_id, inventory_item_id, branch_id). The stock-writing functions
-- still used ON CONFLICT (inventory_item_id, branch_id), which no longer
-- matches a unique constraint. Recreate the five functions with the new key.
-- No data is moved.

BEGIN;

CREATE OR REPLACE FUNCTION public.cancel_order_item_inventory(p_restaurant_id uuid, p_order_item_id uuid, p_returned_qty numeric, p_mode text)
 RETURNS numeric
 LANGUAGE plpgsql
AS $function$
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

    -- صف سبق أن سُجّل لهذا البند بأي وضع (إرجاع أو هدر) يكفي لمنع التكرار.
    IF EXISTS (
        SELECT 1 FROM inventory_transactions
         WHERE restaurant_id = p_restaurant_id
           AND idempotency_key LIKE 'item_cancel:' || p_order_item_id || ':%'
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
        ON CONFLICT (restaurant_id, inventory_item_id, branch_id) DO UPDATE
            SET quantity = v_stock + v_back, updated_at = now();

        IF v_back > 0 THEN
            INSERT INTO inventory_transactions
                (restaurant_id, inventory_item_id, type, qty_change, qty_after,
                 order_id, staff_id, note, branch_id, idempotency_key)
            VALUES
                (p_restaurant_id, rec.inventory_item_id, 'refund_in', v_back, v_stock + v_back,
                 v_item.order_id, v_item.created_by, 'item cancel return', v_branch,
                 'item_cancel:' || p_order_item_id || ':return:' || rec.inventory_item_id);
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
                 'item_cancel:' || p_order_item_id || ':waste:' || rec.inventory_item_id);
        END IF;
    END LOOP;

    RETURN v_returned;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.inventory_apply_stock_delta(p_inventory_item_id uuid, p_branch_id uuid, p_delta numeric)
 RETURNS numeric
 LANGUAGE plpgsql
AS $function$
DECLARE
    v_restaurant UUID;
    v_qty        NUMERIC(12, 3);
BEGIN
    SELECT restaurant_id INTO v_restaurant
      FROM inventory_items
     WHERE id = p_inventory_item_id;
    IF v_restaurant IS NULL THEN
        RAISE EXCEPTION 'inventory item % not found', p_inventory_item_id;
    END IF;
    INSERT INTO inventory_stock
        (restaurant_id, inventory_item_id, branch_id, quantity)
    VALUES
        (v_restaurant, p_inventory_item_id, p_branch_id, p_delta)
    ON CONFLICT (restaurant_id, inventory_item_id, branch_id) DO UPDATE
        SET quantity = inventory_stock.quantity + EXCLUDED.quantity,
            updated_at = now()
    RETURNING quantity INTO v_qty;
    RETURN v_qty;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.inventory_item_init_stock()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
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
    ON CONFLICT (restaurant_id, inventory_item_id, branch_id) DO NOTHING;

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
$function$
;

CREATE OR REPLACE FUNCTION public.sync_inventory_stock_from_item_total()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
    v_total  NUMERIC(12, 3);
    v_delta  NUMERIC(12, 3);
    v_branch UUID;
BEGIN
    IF NEW.quantity IS NOT DISTINCT FROM OLD.quantity THEN
        RETURN NEW;
    END IF;
    SELECT COALESCE(SUM(quantity), 0) INTO v_total
      FROM inventory_stock
     WHERE inventory_item_id = NEW.id;
    -- The item total was already synced from stock; do not apply it twice.
    IF v_total = NEW.quantity THEN
        RETURN NEW;
    END IF;
    v_delta := NEW.quantity - v_total;
    v_branch := COALESCE(NEW.branch_id, inventory_default_branch_id(NEW.restaurant_id));
    IF v_branch IS NULL THEN
        RETURN NEW;
    END IF;
    INSERT INTO inventory_stock
        (restaurant_id, inventory_item_id, branch_id, quantity, min_quantity)
    VALUES
        (NEW.restaurant_id, NEW.id, v_branch, NEW.quantity, NEW.min_quantity)
    ON CONFLICT (restaurant_id, inventory_item_id, branch_id) DO UPDATE
        SET quantity = inventory_stock.quantity + v_delta,
            updated_at = now();
    RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.sync_stock_from_lots()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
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
        ON CONFLICT (restaurant_id, inventory_item_id, branch_id) DO UPDATE
            SET quantity = EXCLUDED.quantity, updated_at = now();
    END IF;
    RETURN NULL;
END;
$function$
;

COMMIT;

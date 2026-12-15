-- ============================================================================
-- RMan — 56_inventory_stock.sql
-- Phase 1 of the inventory redesign:
--   * One shared raw material (inventory_items) with a stock row per branch
--     (inventory_stock). The usage unit stays on inventory_items (display only).
--   * Minimum / alert level per branch (inventory_stock.min_quantity).
--   * Stock movements carry a required branch and a type-driven sign.
--   * Opening balance is allowed once per item + branch.
--   * Transfer movements link to inventory_transfers through transfer_id.
--   * Stock count sheets: inventory_counts + inventory_count_items.
--   * Backfill existing items/quantities/branches into inventory_stock.
--
-- inventory_items.quantity stays as the sum of all branch rows until the API
-- is migrated (phase 2), so existing recipes, alerts and tests keep working.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) Guarantee a default branch for every restaurant
-- ----------------------------------------------------------------------------
INSERT INTO branches (restaurant_id, name, is_default, is_active)
SELECT r.id, 'Main', TRUE, TRUE
  FROM restaurants r
 WHERE NOT EXISTS (SELECT 1 FROM branches b WHERE b.restaurant_id = r.id);

UPDATE branches b
   SET is_default = TRUE
 WHERE b.is_default = FALSE
   AND NOT EXISTS (
       SELECT 1 FROM branches b2
        WHERE b2.restaurant_id = b.restaurant_id AND b2.is_default
   )
   AND b.id = (
       SELECT b3.id FROM branches b3
        WHERE b3.restaurant_id = b.restaurant_id
        ORDER BY b3.created_at ASC, b3.id ASC
        LIMIT 1
   );

CREATE OR REPLACE FUNCTION inventory_default_branch_id(p_restaurant_id UUID)
RETURNS UUID
LANGUAGE plpgsql AS $$
DECLARE
    v_id UUID;
BEGIN
    SELECT b.id INTO v_id
      FROM branches b
     WHERE b.restaurant_id = p_restaurant_id
     ORDER BY b.is_default DESC, b.is_active DESC, b.created_at ASC, b.id ASC
     LIMIT 1;
    IF v_id IS NULL THEN
        INSERT INTO branches (restaurant_id, name, is_default, is_active)
        VALUES (p_restaurant_id, 'Main', TRUE, TRUE)
        RETURNING id INTO v_id;
    END IF;
    RETURN v_id;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2) Composite keys needed by the per-branch stock FKs
-- ----------------------------------------------------------------------------
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
          FROM pg_constraint c
          JOIN pg_namespace n ON n.oid = c.connamespace
         WHERE c.conname = 'uq_branches_id_restaurant'
           AND n.nspname = current_schema()
    ) THEN
        ALTER TABLE branches
            ADD CONSTRAINT uq_branches_id_restaurant UNIQUE (id, restaurant_id);
    END IF;
    IF NOT EXISTS (
        SELECT 1
          FROM pg_constraint c
          JOIN pg_namespace n ON n.oid = c.connamespace
         WHERE c.conname = 'uq_inventory_items_id_restaurant'
           AND n.nspname = current_schema()
    ) THEN
        ALTER TABLE inventory_items
            ADD CONSTRAINT uq_inventory_items_id_restaurant UNIQUE (id, restaurant_id);
    END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- 3) inventory_stock — رصيد الخامة في كل فرع (الكمية والحد الأدنى للفرع)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS inventory_stock (
    restaurant_id     UUID           NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    inventory_item_id UUID           NOT NULL,
    branch_id         UUID           NOT NULL,
    quantity          NUMERIC(12, 3) NOT NULL DEFAULT 0,
    min_quantity      NUMERIC(12, 3) NOT NULL DEFAULT 0 CHECK (min_quantity >= 0),
    created_at        TIMESTAMPTZ    NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ    NOT NULL DEFAULT now(),
    PRIMARY KEY (inventory_item_id, branch_id),
    CONSTRAINT inventory_stock_item_fk
        FOREIGN KEY (inventory_item_id, restaurant_id)
        REFERENCES inventory_items (id, restaurant_id) ON DELETE CASCADE,
    CONSTRAINT inventory_stock_branch_fk
        FOREIGN KEY (branch_id, restaurant_id)
        REFERENCES branches (id, restaurant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_inventory_stock_branch
    ON inventory_stock (restaurant_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_inventory_stock_low
    ON inventory_stock (restaurant_id, branch_id)
    WHERE quantity <= min_quantity;

DROP TRIGGER IF EXISTS trg_inventory_stock_updated_at ON inventory_stock;
CREATE TRIGGER trg_inventory_stock_updated_at
    BEFORE UPDATE ON inventory_stock
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- 4) Stock count sheets (ورقة الجرد)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS inventory_counts (
    id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    branch_id     UUID        NOT NULL,
    count_date    DATE        NOT NULL DEFAULT CURRENT_DATE,
    status        TEXT        NOT NULL DEFAULT 'draft'
                  CHECK (status IN ('draft', 'posted', 'cancelled')),
    notes         TEXT,
    created_by    UUID        REFERENCES staff (id) ON DELETE SET NULL,
    posted_by     UUID        REFERENCES staff (id) ON DELETE SET NULL,
    posted_at     TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT inventory_counts_branch_fk
        FOREIGN KEY (branch_id, restaurant_id)
        REFERENCES branches (id, restaurant_id) ON DELETE CASCADE,
    CONSTRAINT inventory_counts_posted_at
        CHECK (status <> 'posted' OR posted_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_inventory_counts_restaurant
    ON inventory_counts (restaurant_id, branch_id, count_date DESC);

DROP TRIGGER IF EXISTS trg_inventory_counts_updated_at ON inventory_counts;
CREATE TRIGGER trg_inventory_counts_updated_at
    BEFORE UPDATE ON inventory_counts
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS inventory_count_items (
    id                UUID           PRIMARY KEY DEFAULT gen_random_uuid(),
    count_id          UUID           NOT NULL REFERENCES inventory_counts (id) ON DELETE CASCADE,
    inventory_item_id UUID           NOT NULL REFERENCES inventory_items (id) ON DELETE RESTRICT,
    unit              TEXT           NOT NULL,
    book_quantity     NUMERIC(12, 3) NOT NULL DEFAULT 0,
    actual_quantity   NUMERIC(12, 3) CHECK (actual_quantity IS NULL OR actual_quantity >= 0),
    difference        NUMERIC(12, 3) GENERATED ALWAYS AS (actual_quantity - book_quantity) STORED,
    transaction_id    BIGINT         REFERENCES inventory_transactions (id) ON DELETE SET NULL,
    created_at        TIMESTAMPTZ    NOT NULL DEFAULT now(),
    CONSTRAINT inventory_count_items_unique UNIQUE (count_id, inventory_item_id)
);

CREATE INDEX IF NOT EXISTS idx_inventory_count_items_item
    ON inventory_count_items (inventory_item_id);

-- ----------------------------------------------------------------------------
-- 5) inventory_transactions — branch, opening type, transfer/count links
-- ----------------------------------------------------------------------------
ALTER TABLE inventory_transactions
    DROP CONSTRAINT IF EXISTS inventory_transactions_type_check;
ALTER TABLE inventory_transactions
    ADD CONSTRAINT inventory_transactions_type_check
    CHECK (type IN ('purchase', 'usage', 'waste', 'adjustment', 'refund_in',
                    'count', 'transfer', 'opening'));

ALTER TABLE inventory_transactions
    ADD COLUMN IF NOT EXISTS transfer_id UUID REFERENCES inventory_transfers (id) ON DELETE SET NULL;
ALTER TABLE inventory_transactions
    ADD COLUMN IF NOT EXISTS count_id UUID REFERENCES inventory_counts (id) ON DELETE SET NULL;

-- ----------------------------------------------------------------------------
-- 6) Backfill stock from the old per-item quantity/branch model
-- ----------------------------------------------------------------------------
INSERT INTO inventory_stock
    (restaurant_id, inventory_item_id, branch_id, quantity, min_quantity)
SELECT i.restaurant_id,
       i.id,
       COALESCE(i.branch_id, inventory_default_branch_id(i.restaurant_id)),
       i.quantity,
       i.min_quantity
  FROM inventory_items i
ON CONFLICT (inventory_item_id, branch_id) DO NOTHING;

-- Every historical movement must have a branch.
UPDATE inventory_transactions t
   SET branch_id = COALESCE(i.branch_id, inventory_default_branch_id(t.restaurant_id))
  FROM inventory_items i
 WHERE i.id = t.inventory_item_id
   AND t.branch_id IS NULL;

-- Link historical transfer movements to their transfer header when the old
-- note has the "Transfer <uuid> out|in" shape.
UPDATE inventory_transactions t
   SET transfer_id = m.transfer_id
  FROM (
      SELECT id,
             (regexp_match(note,
                 '^Transfer ([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}) (out|in)$'))[1]::uuid AS transfer_id
        FROM inventory_transactions
       WHERE type = 'transfer'
         AND note ~ '^Transfer [0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12} (out|in)$'
  ) m
  JOIN inventory_transfers tr ON tr.id = m.transfer_id
 WHERE t.id = m.id
   AND t.transfer_id IS NULL;

-- Default branch for callers that still omit branch_id (old API paths).
CREATE OR REPLACE FUNCTION inventory_transaction_set_branch() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
    v_item_branch UUID;
BEGIN
    IF NEW.branch_id IS NULL THEN
        SELECT i.branch_id INTO v_item_branch
          FROM inventory_items i
         WHERE i.id = NEW.inventory_item_id;
        NEW.branch_id := COALESCE(v_item_branch, inventory_default_branch_id(NEW.restaurant_id));
    END IF;
    IF NEW.branch_id IS NULL THEN
        RAISE EXCEPTION 'branch_id is required for an inventory transaction'
            USING ERRCODE = 'not_null_violation';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_inventory_transactions_set_branch ON inventory_transactions;
CREATE TRIGGER trg_inventory_transactions_set_branch
    BEFORE INSERT ON inventory_transactions
    FOR EACH ROW EXECUTE FUNCTION inventory_transaction_set_branch();

ALTER TABLE inventory_transactions
    ALTER COLUMN branch_id SET NOT NULL;

-- Old API versions let the client send any sign for any type. Bring the
-- history in line with the type-driven rule before the check is created,
-- otherwise the migration fails on databases that already have movements.
-- Zero-quantity rows changed nothing, so they carry no stock effect.
DELETE FROM inventory_transactions
 WHERE qty_change IS NULL OR qty_change = 0;

UPDATE inventory_transactions
   SET qty_change = ABS(qty_change)
 WHERE type IN ('purchase', 'refund_in', 'opening')
   AND qty_change < 0;

UPDATE inventory_transactions
   SET qty_change = -ABS(qty_change)
 WHERE type IN ('usage', 'waste')
   AND qty_change > 0;

ALTER TABLE inventory_transactions
    DROP CONSTRAINT IF EXISTS inventory_transactions_sign_check;
ALTER TABLE inventory_transactions
    ADD CONSTRAINT inventory_transactions_sign_check
    CHECK (
        (type IN ('purchase', 'refund_in', 'opening') AND qty_change > 0)
        OR (type IN ('usage', 'waste') AND qty_change < 0)
        OR (type IN ('adjustment', 'transfer', 'count') AND qty_change <> 0)
    );

-- One opening balance per item + branch; later additions are adjustments.
CREATE UNIQUE INDEX IF NOT EXISTS uq_inventory_transactions_opening
    ON inventory_transactions (inventory_item_id, branch_id)
    WHERE type = 'opening';

CREATE INDEX IF NOT EXISTS idx_inventory_transactions_branch
    ON inventory_transactions (restaurant_id, branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inventory_transactions_transfer
    ON inventory_transactions (transfer_id) WHERE transfer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inventory_transactions_count
    ON inventory_transactions (count_id) WHERE count_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 7) Per-branch alerts view
-- ----------------------------------------------------------------------------
CREATE OR REPLACE VIEW v_inventory_stock_alerts AS
SELECT s.inventory_item_id,
       s.branch_id,
       s.restaurant_id,
       i.name,
       i.unit,
       b.name AS branch_name,
       s.quantity,
       s.min_quantity,
       s.min_quantity - s.quantity AS shortage
  FROM inventory_stock s
  JOIN inventory_items i
    ON i.id = s.inventory_item_id
   AND i.restaurant_id = s.restaurant_id
  JOIN branches b ON b.id = s.branch_id
 WHERE i.is_active
   AND s.quantity <= s.min_quantity;

-- ----------------------------------------------------------------------------
-- 8) Keep inventory_items.quantity = sum of branch stock (transition support)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION sync_inventory_item_total_from_stock() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
    v_item  UUID;
    v_total NUMERIC(12, 3);
BEGIN
    IF TG_OP = 'DELETE' THEN
        v_item := OLD.inventory_item_id;
    ELSE
        v_item := NEW.inventory_item_id;
    END IF;
    SELECT COALESCE(SUM(quantity), 0) INTO v_total
      FROM inventory_stock
     WHERE inventory_item_id = v_item;
    UPDATE inventory_items
       SET quantity = v_total
     WHERE id = v_item
       AND quantity IS DISTINCT FROM v_total;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_inventory_stock_sync_total ON inventory_stock;
CREATE TRIGGER trg_inventory_stock_sync_total
    AFTER INSERT OR UPDATE OR DELETE ON inventory_stock
    FOR EACH ROW EXECUTE FUNCTION sync_inventory_item_total_from_stock();

CREATE OR REPLACE FUNCTION sync_inventory_stock_from_item_total() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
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
    ON CONFLICT (inventory_item_id, branch_id) DO UPDATE
        SET quantity = inventory_stock.quantity + v_delta,
            updated_at = now();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_inventory_items_sync_stock ON inventory_items;
CREATE TRIGGER trg_inventory_items_sync_stock
    AFTER UPDATE OF quantity ON inventory_items
    FOR EACH ROW EXECUTE FUNCTION sync_inventory_stock_from_item_total();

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
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_inventory_items_init_stock ON inventory_items;
CREATE TRIGGER trg_inventory_items_init_stock
    AFTER INSERT ON inventory_items
    FOR EACH ROW EXECUTE FUNCTION inventory_item_init_stock();

-- ----------------------------------------------------------------------------
-- 9) Helper: apply a delta to one branch stock row, return the branch balance
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION inventory_apply_stock_delta(
    p_inventory_item_id UUID,
    p_branch_id UUID,
    p_delta NUMERIC
)
RETURNS NUMERIC
LANGUAGE plpgsql AS $$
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
    ON CONFLICT (inventory_item_id, branch_id) DO UPDATE
        SET quantity = inventory_stock.quantity + EXCLUDED.quantity,
            updated_at = now()
    RETURNING quantity INTO v_qty;
    RETURN v_qty;
END;
$$;

-- ----------------------------------------------------------------------------
-- 10) Refresh order-confirm deduction: deduct from the order branch first
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION deduct_inventory_on_confirm() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
    rec      RECORD;
    v_branch UUID;
    v_qty    NUMERIC(12, 3);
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
-- 11) Refresh refund restock: return to the order branch
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION trg_refunds_apply() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
    r        RECORD;
    v_branch UUID;
    v_qty    NUMERIC(12, 3);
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

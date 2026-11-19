-- ============================================================================
-- RMan — 07_payments_refunds.sql
-- المدفوعات والمرتجعات والمفاتيح الحاجزة (§16.1، §16.3).
-- يعتمد على 01/04/06 (orders, inventory, shifts).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- payments — كل دفعة محصّلة (كلي/جزئي/مقدم)
-- ----------------------------------------------------------------------------
CREATE TABLE payments (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id   UUID        NOT NULL REFERENCES restaurants (id) ON DELETE RESTRICT,
    order_id        UUID        NOT NULL REFERENCES orders (id) ON DELETE RESTRICT,
    shift_id        UUID        REFERENCES shifts (id) ON DELETE SET NULL,
    method          TEXT        NOT NULL
                    CHECK (method IN ('cash', 'card', 'transfer', 'wallet', 'online')),
    amount          NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
    tip_amount      NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (tip_amount >= 0),
    idempotency_key TEXT        NOT NULL,
    status          TEXT        NOT NULL DEFAULT 'captured'
                    CHECK (status IN ('captured', 'partially_refunded', 'refunded')),
    reference       TEXT,
    received_by     UUID        REFERENCES staff (id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT payments_idempotency_unique UNIQUE (restaurant_id, idempotency_key)
);

CREATE INDEX idx_payments_order ON payments (order_id, created_at);
CREATE INDEX idx_payments_shift ON payments (shift_id) WHERE shift_id IS NOT NULL;
CREATE INDEX idx_payments_restaurant_created ON payments (restaurant_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- refunds — المرتجع وإلغاء الدفع (append-only بعد الاعتماد)
-- ----------------------------------------------------------------------------
CREATE TABLE refunds (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id     UUID        NOT NULL REFERENCES restaurants (id) ON DELETE RESTRICT,
    order_id          UUID        NOT NULL REFERENCES orders (id) ON DELETE RESTRICT,
    payment_id        UUID        REFERENCES payments (id) ON DELETE SET NULL,
    amount            NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
    refund_method     TEXT        NOT NULL
                      CHECK (refund_method IN ('cash', 'card', 'original')),
    reason_code       TEXT        NOT NULL
                      CHECK (reason_code IN ('wrong_order', 'quality', 'customer_cancel',
                                             'duplicate', 'correction', 'other')),
    notes             TEXT,
    requested_by      UUID        NOT NULL REFERENCES staff (id) ON DELETE RESTRICT,
    approved_by       UUID        REFERENCES staff (id) ON DELETE SET NULL,
    shift_id          UUID        REFERENCES shifts (id) ON DELETE SET NULL,
    original_shift_id UUID        REFERENCES shifts (id) ON DELETE SET NULL,
    status            TEXT        NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'approved', 'rejected')),
    restock           BOOLEAN     NOT NULL DEFAULT FALSE,
    reference         TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    approved_at       TIMESTAMPTZ,
    CONSTRAINT refunds_reason_notes CHECK (reason_code <> 'other' OR notes IS NOT NULL),
    CONSTRAINT refunds_approved_fields CHECK (
        status <> 'approved' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
);

CREATE INDEX idx_refunds_order ON refunds (order_id, created_at);
CREATE INDEX idx_refunds_status ON refunds (restaurant_id, status, created_at DESC);
CREATE INDEX idx_refunds_payment ON refunds (payment_id) WHERE payment_id IS NOT NULL;
CREATE INDEX idx_refunds_shift ON refunds (shift_id) WHERE shift_id IS NOT NULL;

-- المرتجع المعتمد نهائي: التصحيح بمرتجع مقابل (§16.0).
CREATE OR REPLACE FUNCTION guard_approved_refund() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.status = 'approved' AND NEW.status <> 'approved' THEN
        RAISE EXCEPTION 'refund % is approved and immutable', OLD.id
            USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.status = 'approved' AND NEW.amount <> OLD.amount THEN
        RAISE EXCEPTION 'refund % amount cannot change after approval', OLD.id
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_refunds_guard_approved BEFORE UPDATE ON refunds
    FOR EACH ROW EXECUTE FUNCTION guard_approved_refund();

-- ----------------------------------------------------------------------------
-- idempotency_keys — منع تكرار الدفع/المرتجع/المزامنة (§16.3)
-- ----------------------------------------------------------------------------
CREATE TABLE idempotency_keys (
    restaurant_id   UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    scope           TEXT        NOT NULL
                    CHECK (scope IN ('orders.create', 'orders.pay', 'refunds.create',
                                     'sync.orders')),
    key             TEXT        NOT NULL,
    request_hash    TEXT        NOT NULL,
    response_status INTEGER,
    response_body   JSONB,
    resource_id     UUID,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at      TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (restaurant_id, scope, key),
    CONSTRAINT idempotency_expiry_after_creation CHECK (expires_at > created_at)
);

CREATE INDEX idx_idempotency_expires ON idempotency_keys (expires_at);

-- ----------------------------------------------------------------------------
-- FK المؤجّل: inventory_transactions.refund_id
-- ----------------------------------------------------------------------------
ALTER TABLE inventory_transactions
    ADD CONSTRAINT fk_inventory_transactions_refund
    FOREIGN KEY (refund_id) REFERENCES refunds (id) ON DELETE SET NULL;

-- ----------------------------------------------------------------------------
-- إعادة حساب payment_status للطلب من المدفوعات والمرتجعات المعتمدة
--   unpaid → partial → paid، ثم partially_refunded / refunded.
-- (تغيير orders.status إلى paid مسؤولية الـ API في الدفعة 6.)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION recalc_order_payment_status(p_order_id UUID) RETURNS VOID
LANGUAGE plpgsql AS $$
DECLARE
    v_paid     NUMERIC(12, 2);
    v_refunded NUMERIC(12, 2);
    v_total    NUMERIC(12, 2);
    v_status   TEXT;
BEGIN
    SELECT COALESCE(SUM(amount), 0) INTO v_paid
      FROM payments WHERE order_id = p_order_id;
    SELECT COALESCE(SUM(amount), 0) INTO v_refunded
      FROM refunds WHERE order_id = p_order_id AND status = 'approved';
    SELECT grand_total INTO v_total FROM orders WHERE id = p_order_id;

    IF v_refunded > 0 THEN
        v_status := CASE WHEN v_refunded >= v_paid THEN 'refunded' ELSE 'partially_refunded' END;
    ELSIF v_paid <= 0 THEN
        v_status := 'unpaid';
    ELSIF v_paid < v_total THEN
        v_status := 'partial';
    ELSE
        v_status := 'paid';
    END IF;

    UPDATE orders SET payment_status = v_status WHERE id = p_order_id;
END;
$$;

CREATE OR REPLACE FUNCTION trg_payments_recalc() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM recalc_order_payment_status(COALESCE(NEW.order_id, OLD.order_id));
    IF TG_OP = 'UPDATE' AND NEW.order_id IS DISTINCT FROM OLD.order_id THEN
        PERFORM recalc_order_payment_status(OLD.order_id);
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER trg_payments_payment_status
    AFTER INSERT OR UPDATE OR DELETE ON payments
    FOR EACH ROW EXECUTE FUNCTION trg_payments_recalc();

-- حالة الدفعة تتبع مرتجعاته المعتمدة.
CREATE OR REPLACE FUNCTION sync_payment_refund_status(p_payment_id UUID) RETURNS VOID
LANGUAGE plpgsql AS $$
DECLARE
    v_amount   NUMERIC(12, 2);
    v_refunded NUMERIC(12, 2);
BEGIN
    SELECT amount INTO v_amount FROM payments WHERE id = p_payment_id;
    IF v_amount IS NULL THEN
        RETURN;
    END IF;
    SELECT COALESCE(SUM(amount), 0) INTO v_refunded
      FROM refunds WHERE payment_id = p_payment_id AND status = 'approved';

    UPDATE payments
       SET status = CASE
             WHEN v_refunded <= 0 THEN 'captured'
             WHEN v_refunded >= v_amount THEN 'refunded'
             ELSE 'partially_refunded'
           END
     WHERE id = p_payment_id;
END;
$$;

-- المرتجع المعتمد: يعيد الخامات للمخزون عند restock، ويحدّث حالة الطلب والدفعة.
CREATE OR REPLACE FUNCTION trg_refunds_apply() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
    r RECORD;
BEGIN
    IF NEW.status = 'approved' AND OLD.status IS DISTINCT FROM 'approved' AND NEW.restock THEN
        FOR r IN
            SELECT u.inventory_item_id,
                   SUM(u.qty_per_unit * oi.qty) AS returned
              FROM order_items oi
              JOIN inventory_usage u ON u.menu_item_id = oi.menu_item_id
             WHERE oi.order_id = NEW.order_id
               AND oi.status <> 'cancelled'
             GROUP BY u.inventory_item_id
        LOOP
            UPDATE inventory_items
               SET quantity = quantity + r.returned
             WHERE id = r.inventory_item_id;

            INSERT INTO inventory_transactions
                (restaurant_id, inventory_item_id, type, qty_change, qty_after,
                 order_id, refund_id, staff_id, note)
            SELECT NEW.restaurant_id, r.inventory_item_id, 'refund_in', r.returned,
                   ii.quantity, NEW.order_id, NEW.id, NEW.approved_by, 'refund restock'
              FROM inventory_items ii
             WHERE ii.id = r.inventory_item_id;
        END LOOP;
    END IF;

    PERFORM recalc_order_payment_status(NEW.order_id);
    IF NEW.payment_id IS NOT NULL THEN
        PERFORM sync_payment_refund_status(NEW.payment_id);
    END IF;

    RETURN NULL;
END;
$$;

CREATE TRIGGER trg_refunds_apply_state
    AFTER UPDATE ON refunds
    FOR EACH ROW
    WHEN (NEW.status IS DISTINCT FROM OLD.status OR NEW.amount <> OLD.amount)
    EXECUTE FUNCTION trg_refunds_apply();

-- ============================================================================
-- RMan — 06_shifts_migration.sql
-- ورديات الكاشير ودرج النقد (§5).
-- يعتمد على 01_schema.sql؛ ويكمل FK المؤجّل orders.shift_id.
-- ============================================================================

CREATE TABLE shifts (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE RESTRICT,
    staff_id      UUID        NOT NULL REFERENCES staff (id) ON DELETE RESTRICT,
    opened_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    closed_at     TIMESTAMPTZ,
    opening_cash  NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (opening_cash >= 0),
    expected_cash NUMERIC(12, 2),
    counted_cash  NUMERIC(12, 2) CHECK (counted_cash >= 0),
    -- سالب = عجز، موجب = زيادة (§5)
    difference    NUMERIC(12, 2) GENERATED ALWAYS AS (counted_cash - expected_cash) STORED,
    status        TEXT        NOT NULL DEFAULT 'open'
                  CHECK (status IN ('open', 'closed', 'approved')),
    notes         TEXT,
    approved_by   UUID        REFERENCES staff (id) ON DELETE SET NULL,
    approved_at   TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT shifts_closed_after_opened
        CHECK (closed_at IS NULL OR closed_at >= opened_at),
    CONSTRAINT shifts_closed_needs_count
        CHECK (status = 'open' OR counted_cash IS NOT NULL)
);

CREATE INDEX idx_shifts_restaurant_opened ON shifts (restaurant_id, opened_at DESC);
CREATE INDEX idx_shifts_staff ON shifts (staff_id, opened_at DESC);
-- وردية مفتوحة واحدة فقط لكل كاشير في نفس الوقت (§5).
CREATE UNIQUE INDEX uq_shifts_one_open_per_staff
    ON shifts (staff_id) WHERE status = 'open';

CREATE TRIGGER trg_shifts_updated_at BEFORE UPDATE ON shifts
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- الوردية المعتمدة نهائية: لا تعديل بعد approved (§4، §5).
CREATE OR REPLACE FUNCTION guard_approved_shift() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.status = 'approved' THEN
        RAISE EXCEPTION 'shift % is approved and immutable', OLD.id
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_shifts_guard_approved BEFORE UPDATE ON shifts
    FOR EACH ROW EXECUTE FUNCTION guard_approved_shift();

-- ----------------------------------------------------------------------------
-- FK المؤجّل من 01_schema.sql
-- ----------------------------------------------------------------------------
ALTER TABLE orders
    ADD CONSTRAINT fk_orders_shift
    FOREIGN KEY (shift_id) REFERENCES shifts (id) ON DELETE SET NULL;

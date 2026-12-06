-- ============================================================================
-- RMan — 16_cash_movements.sql
-- حركات النقد خارج المبيعات: مصروف من الدرج (paid_out) وسحب إلى الخزنة (cash_drop).
-- بدونها لا يمكن أن يساوي expected_cash ما في الدرج فعلًا.
-- يعتمد على 06_shifts_migration.sql.
-- ============================================================================

CREATE TABLE cash_movements (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    shift_id      UUID        NOT NULL REFERENCES shifts (id) ON DELETE CASCADE,
    kind          TEXT        NOT NULL CHECK (kind IN ('paid_out', 'cash_drop')),
    amount        NUMERIC(12,2) NOT NULL CHECK (amount > 0),
    -- لماذا خرج النقد: تقرير الفروقات يحتاج سببًا لا رقمًا فقط.
    reason_code   TEXT        NOT NULL
                  CHECK (
                      (kind = 'paid_out'  AND reason_code IN ('supplies', 'maintenance', 'transport', 'staff_advance', 'other'))
                   OR (kind = 'cash_drop' AND reason_code IN ('mid_shift', 'safe_deposit'))
                  ),
    notes         TEXT,
    created_by    UUID        REFERENCES staff (id) ON DELETE SET NULL,
    -- يُملأ فقط عندما يتجاوز المصروف سقف الكاشير ويأذن به مدير/أدمن.
    approved_by   UUID        REFERENCES staff (id) ON DELETE SET NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),

    -- "other" بلا تفسير لا يُراجع ولا يُفهم.
    CONSTRAINT cash_movements_other_needs_notes
        CHECK (reason_code <> 'other' OR (notes IS NOT NULL AND length(btrim(notes)) > 0))
);

CREATE INDEX idx_cash_movements_shift ON cash_movements (shift_id, created_at);
CREATE INDEX idx_cash_movements_restaurant ON cash_movements (restaurant_id, created_at);

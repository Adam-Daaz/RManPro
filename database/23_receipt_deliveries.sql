-- ============================================================================
-- RMan — 23_receipt_deliveries.sql
-- Persistent log of e-receipt delivery attempts (item 13 follow-up).
--
-- Issuance must never wait for delivery, so the row is written after the
-- attempt: 'sent' (webhook 2xx), 'mocked' (console provider) or 'failed'
-- (network/timeout/non-2xx). The row keeps the provider and the last error so
-- a manager can tell "the customer never got a receipt" from "no receipt was
-- ever issued".
-- ============================================================================

CREATE TABLE IF NOT EXISTS receipt_deliveries (
    id             UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id  UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    order_id       UUID        NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    invoice_number TEXT,
    channel        TEXT        NOT NULL DEFAULT 'e_receipt',
    provider       TEXT        NOT NULL,
    status         TEXT        NOT NULL CHECK (status IN ('sent', 'mocked', 'failed')),
    attempts       INTEGER     NOT NULL DEFAULT 1,
    last_error     TEXT,
    sent_at        TIMESTAMPTZ,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_receipt_deliveries_restaurant
    ON receipt_deliveries (restaurant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_receipt_deliveries_order
    ON receipt_deliveries (order_id);

-- ============================================================================
-- RMan — 11_splits_discounts.sql
-- تقسيم الفواتير (§16.8) والخصومات والعروض (§16.9).
-- يعتمد على 01/07 (orders, items, payments, staff).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- order_splits — تقسيم الفاتورة بين أشخاص/بنود
-- ----------------------------------------------------------------------------
CREATE TABLE order_splits (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    order_id      UUID        NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    label         TEXT        NOT NULL,
    amount_due    NUMERIC(12, 2) NOT NULL CHECK (amount_due >= 0),
    status        TEXT        NOT NULL DEFAULT 'open'
                  CHECK (status IN ('open', 'paid', 'void')),
    payment_id    UUID        REFERENCES payments (id) ON DELETE SET NULL,
    paid_at       TIMESTAMPTZ,
    void_reason   TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT order_splits_label_unique UNIQUE (order_id, label),
    CONSTRAINT order_splits_paid_consistency
        CHECK (status <> 'paid' OR (payment_id IS NOT NULL AND paid_at IS NOT NULL)),
    CONSTRAINT order_splits_void_reason
        CHECK (status <> 'void' OR void_reason IS NOT NULL)
);

CREATE INDEX idx_order_splits_order ON order_splits (order_id, created_at);
CREATE INDEX idx_order_splits_open ON order_splits (restaurant_id) WHERE status = 'open';

CREATE TRIGGER trg_order_splits_updated_at BEFORE UPDATE ON order_splits
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- FK المؤجّل من 01_schema.sql (order_items.split_id)
ALTER TABLE order_items
    ADD CONSTRAINT fk_order_items_split
    FOREIGN KEY (split_id) REFERENCES order_splits (id) ON DELETE SET NULL;

-- ----------------------------------------------------------------------------
-- discounts — تعريفات العروض والأكواد
-- ----------------------------------------------------------------------------
CREATE TABLE discounts (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id          UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    code                   TEXT,
    name                   TEXT        NOT NULL,
    type                   TEXT        NOT NULL
                           CHECK (type IN ('percent', 'fixed', 'free_item')),
    value                  NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (value >= 0),
    scope                  TEXT        NOT NULL DEFAULT 'order'
                           CHECK (scope IN ('order', 'item', 'category')),
    -- معرّف الفئة أو الصنف الذي ينطبق عليه العرض (بحسب scope).
    applies_to             UUID,
    min_order_total        NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (min_order_total >= 0),
    max_discount           NUMERIC(12, 2) CHECK (max_discount IS NULL OR max_discount >= 0),
    starts_at              TIMESTAMPTZ,
    ends_at                TIMESTAMPTZ,
    usage_limit            INTEGER     CHECK (usage_limit IS NULL OR usage_limit > 0),
    per_customer_limit     INTEGER     CHECK (per_customer_limit IS NULL OR per_customer_limit > 0),
    used_count             INTEGER     NOT NULL DEFAULT 0 CHECK (used_count >= 0),
    requires_approval_over NUMERIC(12, 2)
                           CHECK (requires_approval_over IS NULL OR requires_approval_over >= 0),
    is_active              BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT discounts_percent_range CHECK (type <> 'percent' OR value <= 100),
    CONSTRAINT discounts_window CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at),
    CONSTRAINT discounts_code_unique_per_restaurant UNIQUE (restaurant_id, code)
);

CREATE INDEX idx_discounts_active ON discounts (restaurant_id, is_active, starts_at, ends_at);

CREATE TRIGGER trg_discounts_updated_at BEFORE UPDATE ON discounts
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- order_discounts — الخصومات المطبّقة ومن وافق عليها
-- ----------------------------------------------------------------------------
CREATE TABLE order_discounts (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    order_id      UUID        NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    order_item_id UUID        REFERENCES order_items (id) ON DELETE CASCADE,
    -- nullable: الخصم اليدوي ليس له تعريف في discounts.
    discount_id   UUID        REFERENCES discounts (id) ON DELETE SET NULL,
    type          TEXT        NOT NULL
                  CHECK (type IN ('percent', 'fixed', 'free_item')),
    value         NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (value >= 0),
    amount        NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
    reason        TEXT,
    applied_by    UUID        NOT NULL REFERENCES staff (id) ON DELETE RESTRICT,
    approved_by   UUID        REFERENCES staff (id) ON DELETE SET NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT order_discounts_manual_needs_reason
        CHECK (discount_id IS NOT NULL OR reason IS NOT NULL)
);

CREATE INDEX idx_order_discounts_order ON order_discounts (order_id);
CREATE INDEX idx_order_discounts_discount ON order_discounts (discount_id)
    WHERE discount_id IS NOT NULL;

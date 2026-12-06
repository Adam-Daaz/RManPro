-- ============================================================================
-- RMan — 22_branches.sql
-- Multi-branch support (item 9): a restaurant may have many branches.
-- ============================================================================

CREATE TABLE IF NOT EXISTS branches (
    id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    name          TEXT        NOT NULL,
    is_active     BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_branches_restaurant ON branches (restaurant_id);

ALTER TABLE staff
    ADD COLUMN IF NOT EXISTS branch_id UUID REFERENCES branches (id) ON DELETE SET NULL;

ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS branch_id UUID REFERENCES branches (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_orders_branch ON orders (branch_id);
-- Branch-specific overrides for menu item prices.
CREATE TABLE IF NOT EXISTS menu_item_branch_prices (
    restaurant_id UUID NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    menu_item_id  UUID NOT NULL REFERENCES menu_items (id) ON DELETE CASCADE,
    branch_id     UUID NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    price         NUMERIC(12, 2) NOT NULL CHECK (price >= 0),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (restaurant_id, menu_item_id, branch_id)
);

CREATE INDEX IF NOT EXISTS idx_menu_item_branch_prices_branch
  ON menu_item_branch_prices (restaurant_id, branch_id);

ALTER TABLE menu_item_branch_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE menu_item_branch_prices FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS menu_item_branch_prices_tenant ON menu_item_branch_prices;
CREATE POLICY menu_item_branch_prices_tenant ON menu_item_branch_prices
  USING (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid)
  WITH CHECK (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid);
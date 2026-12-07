-- M14: multi-branch inventory scoping, transfers, and branch settings.

ALTER TABLE inventory_items
  ADD COLUMN IF NOT EXISTS branch_id UUID REFERENCES branches (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_inventory_items_branch
  ON inventory_items (restaurant_id, branch_id) WHERE is_active;

ALTER TABLE inventory_transactions
  ADD COLUMN IF NOT EXISTS branch_id UUID REFERENCES branches (id) ON DELETE SET NULL;

UPDATE inventory_transactions t
   SET branch_id = i.branch_id
  FROM inventory_items i
 WHERE t.inventory_item_id = i.id
   AND t.branch_id IS NULL;

ALTER TABLE purchase_orders
  ADD COLUMN IF NOT EXISTS branch_id UUID REFERENCES branches (id) ON DELETE SET NULL;

ALTER TABLE branches
  ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Allow 'transfer' as a stock movement type.
ALTER TABLE inventory_transactions DROP CONSTRAINT IF EXISTS inventory_transactions_type_check;
ALTER TABLE inventory_transactions
  ADD CONSTRAINT inventory_transactions_type_check
  CHECK (type IN ('purchase', 'usage', 'waste', 'adjustment', 'refund_in', 'count', 'transfer'));

CREATE TABLE IF NOT EXISTS inventory_transfers (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
  from_branch_id UUID       REFERENCES branches (id) ON DELETE SET NULL,
  to_branch_id   UUID       REFERENCES branches (id) ON DELETE SET NULL,
  status        TEXT        NOT NULL DEFAULT 'completed'
                CHECK (status IN ('draft', 'in_transit', 'received', 'cancelled', 'completed')),
  notes         TEXT,
  created_by    UUID        REFERENCES staff (id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  received_at   TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS inventory_transfer_items (
  id                   UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id          UUID          NOT NULL REFERENCES inventory_transfers (id) ON DELETE CASCADE,
  inventory_item_id    UUID          REFERENCES inventory_items (id) ON DELETE SET NULL,
  to_inventory_item_id UUID          REFERENCES inventory_items (id) ON DELETE SET NULL,
  item_name            TEXT,
  quantity             NUMERIC(12, 3) NOT NULL CHECK (quantity > 0),
  unit_cost            NUMERIC(12, 4) CHECK (unit_cost >= 0)
);

CREATE INDEX IF NOT EXISTS idx_inventory_transfers_restaurant
  ON inventory_transfers (restaurant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inventory_transfer_items_transfer
  ON inventory_transfer_items (transfer_id);
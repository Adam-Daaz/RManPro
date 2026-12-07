-- M10: inventory expiry, batch tracking, reorder levels and purchase orders.

ALTER TABLE inventory_items
  ADD COLUMN IF NOT EXISTS expiry_date DATE,
  ADD COLUMN IF NOT EXISTS batch_no TEXT,
  ADD COLUMN IF NOT EXISTS reorder_point NUMERIC(12, 3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reorder_qty NUMERIC(12, 3) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS purchase_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
  supplier TEXT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'ordered', 'received', 'cancelled')),
  notes TEXT,
  created_by UUID REFERENCES staff (id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  received_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS purchase_order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id UUID NOT NULL REFERENCES purchase_orders (id) ON DELETE CASCADE,
  inventory_item_id UUID NOT NULL REFERENCES inventory_items (id) ON DELETE CASCADE,
  quantity NUMERIC(12, 3) NOT NULL CHECK (quantity > 0),
  unit_cost NUMERIC(12, 4) CHECK (unit_cost >= 0),
  received_quantity NUMERIC(12, 3) NOT NULL DEFAULT 0,
  expiry_date DATE,
  batch_no TEXT
);

CREATE INDEX IF NOT EXISTS idx_purchase_orders_restaurant ON purchase_orders (restaurant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_po_items_po ON purchase_order_items (purchase_order_id);
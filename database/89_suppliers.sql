-- ============================================================================
-- RMan — 89_suppliers.sql
-- Atlas phase 8: suppliers, the supplier of each material, and price history.
--
-- A supplier is a real row now, not free text on every item, so one name can
-- be corrected in one place. `supplier_prices` keeps what each supplier asked
-- for each material, written when a purchase order is received: that is the
-- price the P&L and the margin check already use.
--
-- Existing text suppliers are moved into the new table and linked, so no
-- history is lost.
-- ============================================================================

CREATE TABLE IF NOT EXISTS suppliers (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    name          TEXT        NOT NULL,
    phone         TEXT,
    email         TEXT,
    notes         TEXT,
    is_active     BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_suppliers_name
    ON suppliers (restaurant_id, lower(name));

DROP TRIGGER IF EXISTS trg_suppliers_updated_at ON suppliers;
CREATE TRIGGER trg_suppliers_updated_at
    BEFORE UPDATE ON suppliers
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE inventory_items
    ADD COLUMN IF NOT EXISTS supplier_id UUID REFERENCES suppliers (id) ON DELETE SET NULL;

ALTER TABLE purchase_orders
    ADD COLUMN IF NOT EXISTS supplier_id UUID REFERENCES suppliers (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_inventory_items_supplier
    ON inventory_items (restaurant_id, supplier_id);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_supplier
    ON purchase_orders (restaurant_id, supplier_id);

-- One price per supplier, material and moment.
CREATE TABLE IF NOT EXISTS supplier_prices (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id     UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    supplier_id       UUID        NOT NULL REFERENCES suppliers (id) ON DELETE CASCADE,
    inventory_item_id UUID        NOT NULL REFERENCES inventory_items (id) ON DELETE CASCADE,
    unit_cost         NUMERIC(12, 4) NOT NULL CHECK (unit_cost >= 0),
    source            TEXT        NOT NULL DEFAULT 'receipt'
                      CHECK (source IN ('receipt', 'manual')),
    purchase_order_id UUID        REFERENCES purchase_orders (id) ON DELETE SET NULL,
    recorded_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_supplier_prices_item
    ON supplier_prices (restaurant_id, inventory_item_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_supplier_prices_supplier
    ON supplier_prices (restaurant_id, supplier_id, recorded_at DESC);

-- Move the old free-text supplier names into rows and link them.
INSERT INTO suppliers (restaurant_id, name)
SELECT DISTINCT restaurant_id, btrim(supplier)
  FROM inventory_items
 WHERE supplier IS NOT NULL AND btrim(supplier) <> ''
ON CONFLICT DO NOTHING;

UPDATE inventory_items i
   SET supplier_id = s.id
  FROM suppliers s
 WHERE i.supplier_id IS NULL
   AND i.supplier IS NOT NULL
   AND s.restaurant_id = i.restaurant_id
   AND lower(s.name) = lower(btrim(i.supplier));

INSERT INTO suppliers (restaurant_id, name)
SELECT DISTINCT restaurant_id, btrim(supplier)
  FROM purchase_orders
 WHERE supplier IS NOT NULL AND btrim(supplier) <> ''
ON CONFLICT DO NOTHING;

UPDATE purchase_orders po
   SET supplier_id = s.id
  FROM suppliers s
 WHERE po.supplier_id IS NULL
   AND po.supplier IS NOT NULL
   AND s.restaurant_id = po.restaurant_id
   AND lower(s.name) = lower(btrim(po.supplier));

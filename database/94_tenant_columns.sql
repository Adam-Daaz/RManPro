-- Stage E — Phase 14: add restaurant_id to the six child tables that have no
-- tenant column. Each table has one owning parent (the parent id is NOT NULL
-- and has a foreign key), so the backfill is deterministic:
--
--   checklist_items         -> checklists (checklist_id)
--   checklist_run_items     -> checklist_runs (run_id)
--   inventory_count_items   -> inventory_counts (count_id)
--   inventory_transfer_items-> inventory_transfers (transfer_id)
--   mfa_recovery_codes      -> staff (staff_id)
--   purchase_order_items    -> purchase_orders (purchase_order_id)
--
-- Other foreign keys on these tables point to inventory items, staff or the
-- template item; they are references, not the owning parent.
--
-- The migration adds the column, backfills from the parent, verifies that no
-- NULL is left, makes the column NOT NULL, adds an index, and installs a
-- BEFORE INSERT trigger that fills the value from the parent (and rejects a
-- value that does not match the parent's tenant). Idempotent.

-- 1) Columns.
ALTER TABLE checklist_items          ADD COLUMN IF NOT EXISTS restaurant_id UUID;
ALTER TABLE checklist_run_items      ADD COLUMN IF NOT EXISTS restaurant_id UUID;
ALTER TABLE inventory_count_items    ADD COLUMN IF NOT EXISTS restaurant_id UUID;
ALTER TABLE inventory_transfer_items ADD COLUMN IF NOT EXISTS restaurant_id UUID;
ALTER TABLE mfa_recovery_codes       ADD COLUMN IF NOT EXISTS restaurant_id UUID;
ALTER TABLE purchase_order_items     ADD COLUMN IF NOT EXISTS restaurant_id UUID;

-- 2) Deterministic backfill from the owning parent.
UPDATE checklist_items c
   SET restaurant_id = p.restaurant_id
  FROM checklists p
 WHERE p.id = c.checklist_id
   AND c.restaurant_id IS NULL;

UPDATE checklist_run_items c
   SET restaurant_id = p.restaurant_id
  FROM checklist_runs p
 WHERE p.id = c.run_id
   AND c.restaurant_id IS NULL;

UPDATE inventory_count_items c
   SET restaurant_id = p.restaurant_id
  FROM inventory_counts p
 WHERE p.id = c.count_id
   AND c.restaurant_id IS NULL;

UPDATE inventory_transfer_items c
   SET restaurant_id = p.restaurant_id
  FROM inventory_transfers p
 WHERE p.id = c.transfer_id
   AND c.restaurant_id IS NULL;

UPDATE mfa_recovery_codes c
   SET restaurant_id = p.restaurant_id
  FROM staff p
 WHERE p.id = c.staff_id
   AND c.restaurant_id IS NULL;

UPDATE purchase_order_items c
   SET restaurant_id = p.restaurant_id
  FROM purchase_orders p
 WHERE p.id = c.purchase_order_id
   AND c.restaurant_id IS NULL;

-- 3) Verification: the NULL count must be zero before NOT NULL is applied.
DO $$
DECLARE
    v_checklist_items          bigint;
    v_checklist_run_items      bigint;
    v_inventory_count_items    bigint;
    v_inventory_transfer_items bigint;
    v_mfa_recovery_codes       bigint;
    v_purchase_order_items     bigint;
    v_total                    bigint;
BEGIN
    SELECT count(*) INTO v_checklist_items          FROM checklist_items          WHERE restaurant_id IS NULL;
    SELECT count(*) INTO v_checklist_run_items      FROM checklist_run_items      WHERE restaurant_id IS NULL;
    SELECT count(*) INTO v_inventory_count_items    FROM inventory_count_items    WHERE restaurant_id IS NULL;
    SELECT count(*) INTO v_inventory_transfer_items FROM inventory_transfer_items WHERE restaurant_id IS NULL;
    SELECT count(*) INTO v_mfa_recovery_codes       FROM mfa_recovery_codes       WHERE restaurant_id IS NULL;
    SELECT count(*) INTO v_purchase_order_items     FROM purchase_order_items     WHERE restaurant_id IS NULL;
    v_total := v_checklist_items + v_checklist_run_items + v_inventory_count_items
             + v_inventory_transfer_items + v_mfa_recovery_codes + v_purchase_order_items;
    IF v_total <> 0 THEN
        RAISE EXCEPTION
            'tenant column backfill left % NULL row(s): checklist_items=%, checklist_run_items=%, inventory_count_items=%, inventory_transfer_items=%, mfa_recovery_codes=%, purchase_order_items=%',
            v_total, v_checklist_items, v_checklist_run_items, v_inventory_count_items,
            v_inventory_transfer_items, v_mfa_recovery_codes, v_purchase_order_items;
    END IF;
    RAISE NOTICE 'tenant columns backfill NULL count: 0';
END
$$;

-- 4) NOT NULL and indexes.
ALTER TABLE checklist_items          ALTER COLUMN restaurant_id SET NOT NULL;
ALTER TABLE checklist_run_items      ALTER COLUMN restaurant_id SET NOT NULL;
ALTER TABLE inventory_count_items    ALTER COLUMN restaurant_id SET NOT NULL;
ALTER TABLE inventory_transfer_items ALTER COLUMN restaurant_id SET NOT NULL;
ALTER TABLE mfa_recovery_codes       ALTER COLUMN restaurant_id SET NOT NULL;
ALTER TABLE purchase_order_items     ALTER COLUMN restaurant_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_checklist_items_restaurant          ON checklist_items (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_checklist_run_items_restaurant      ON checklist_run_items (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_inventory_count_items_restaurant    ON inventory_count_items (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_inventory_transfer_items_restaurant ON inventory_transfer_items (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_mfa_recovery_codes_restaurant       ON mfa_recovery_codes (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_purchase_order_items_restaurant     ON purchase_order_items (restaurant_id);

-- 5) Value on insert: fill from the parent. The parent row is read as the
-- inserting role, so the later RLS tenant context must match the parent's
-- tenant. A supplied restaurant_id that differs from the parent is rejected.
CREATE OR REPLACE FUNCTION public.set_restaurant_id_from_parent()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_parent_id         uuid;
    v_parent_restaurant uuid;
BEGIN
    v_parent_id := (to_jsonb(NEW) ->> TG_ARGV[1])::uuid;
    IF v_parent_id IS NULL THEN
        -- The NOT NULL and foreign key on the parent id reject this row.
        RETURN NEW;
    END IF;

    EXECUTE format('SELECT restaurant_id FROM public.%I WHERE id = $1', TG_ARGV[0])
       INTO v_parent_restaurant
      USING v_parent_id;

    IF v_parent_restaurant IS NULL THEN
        RAISE EXCEPTION '%: parent row % not found in %', TG_TABLE_NAME, v_parent_id, TG_ARGV[0]
            USING ERRCODE = 'foreign_key_violation';
    END IF;

    IF NEW.restaurant_id IS NULL THEN
        NEW.restaurant_id := v_parent_restaurant;
    ELSIF NEW.restaurant_id <> v_parent_restaurant THEN
        RAISE EXCEPTION '%: restaurant_id % does not match parent % restaurant %',
            TG_TABLE_NAME, NEW.restaurant_id, TG_ARGV[0], v_parent_restaurant
            USING ERRCODE = 'check_violation';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_checklist_items_restaurant ON checklist_items;
CREATE TRIGGER trg_checklist_items_restaurant
    BEFORE INSERT ON checklist_items
    FOR EACH ROW EXECUTE FUNCTION public.set_restaurant_id_from_parent('checklists', 'checklist_id');

DROP TRIGGER IF EXISTS trg_checklist_run_items_restaurant ON checklist_run_items;
CREATE TRIGGER trg_checklist_run_items_restaurant
    BEFORE INSERT ON checklist_run_items
    FOR EACH ROW EXECUTE FUNCTION public.set_restaurant_id_from_parent('checklist_runs', 'run_id');

DROP TRIGGER IF EXISTS trg_inventory_count_items_restaurant ON inventory_count_items;
CREATE TRIGGER trg_inventory_count_items_restaurant
    BEFORE INSERT ON inventory_count_items
    FOR EACH ROW EXECUTE FUNCTION public.set_restaurant_id_from_parent('inventory_counts', 'count_id');

DROP TRIGGER IF EXISTS trg_inventory_transfer_items_restaurant ON inventory_transfer_items;
CREATE TRIGGER trg_inventory_transfer_items_restaurant
    BEFORE INSERT ON inventory_transfer_items
    FOR EACH ROW EXECUTE FUNCTION public.set_restaurant_id_from_parent('inventory_transfers', 'transfer_id');

DROP TRIGGER IF EXISTS trg_mfa_recovery_codes_restaurant ON mfa_recovery_codes;
CREATE TRIGGER trg_mfa_recovery_codes_restaurant
    BEFORE INSERT ON mfa_recovery_codes
    FOR EACH ROW EXECUTE FUNCTION public.set_restaurant_id_from_parent('staff', 'staff_id');

DROP TRIGGER IF EXISTS trg_purchase_order_items_restaurant ON purchase_order_items;
CREATE TRIGGER trg_purchase_order_items_restaurant
    BEFORE INSERT ON purchase_order_items
    FOR EACH ROW EXECUTE FUNCTION public.set_restaurant_id_from_parent('purchase_orders', 'purchase_order_id');

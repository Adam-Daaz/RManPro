-- ============================================================================
-- RMan — 67_pack_size.sql
-- Phase 6: pack size field for can/carton purchase units.
-- unit and purchase_unit now allow 'can' and 'carton'.
-- pack_size = number of usage units in one can/carton (must be > 0).
-- ============================================================================

ALTER TABLE inventory_items
  ADD COLUMN IF NOT EXISTS pack_size NUMERIC(12, 3);

DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'inventory_items'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%unit = ANY%'
  LOOP
    EXECUTE format('ALTER TABLE inventory_items DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE inventory_items
  ADD CONSTRAINT chk_inventory_items_unit
  CHECK (unit IN ('kg','g','l','ml','pcs','can','carton'));

ALTER TABLE inventory_items
  ADD CONSTRAINT chk_inventory_items_purchase_unit
  CHECK (purchase_unit IN ('kg','g','l','ml','pcs','can','carton'));

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_inventory_items_pack_size') THEN
    ALTER TABLE inventory_items
      ADD CONSTRAINT chk_inventory_items_pack_size
      CHECK (pack_size IS NULL OR pack_size > 0);
  END IF;
END $$;

-- M14 hardening: store the source item unit on transfer lines so receive can
-- recreate a destination item even if the source row was deleted.

ALTER TABLE inventory_transfer_items
  ADD COLUMN IF NOT EXISTS item_unit TEXT;

UPDATE inventory_transfer_items i
   SET item_unit = inv.unit
  FROM inventory_items inv
 WHERE i.inventory_item_id = inv.id
   AND i.item_unit IS NULL;
-- Phase 6: inventory_stock was keyed (inventory_item_id, branch_id) without
-- restaurant_id. That lets two restaurants share one stock row: the second
-- restaurant's INSERT ... ON CONFLICT silently hit the first restaurant's row,
-- and stock lookups by (item, branch) could return the wrong quantity.
--
-- New key: (restaurant_id, inventory_item_id, branch_id). The composite foreign
-- keys that already tie (item, restaurant) and (branch, restaurant) stay as
-- they are. No data is moved: every existing row keeps its restaurant_id.
--
-- Check first: if a duplicate (inventory_item_id, branch_id) exists under two
-- restaurants, this constraint creation fails and nothing is changed. That is
-- the intended behaviour; resolve the duplicates by hand.

BEGIN;

-- Guard: refuse to build a key that is not unique yet. A duplicate means two
-- restaurants already share one stock row, which must be merged by hand.
DO $$
DECLARE
  dupes int;
BEGIN
  SELECT COUNT(*) INTO dupes
    FROM (
      SELECT inventory_item_id, branch_id
        FROM inventory_stock
       GROUP BY inventory_item_id, branch_id
      HAVING COUNT(DISTINCT restaurant_id) > 1
    ) d;
  IF dupes > 0 THEN
    RAISE EXCEPTION
      'inventory_stock has % (item, branch) pair(s) shared by multiple restaurants; merge them by hand before this migration',
      dupes;
  END IF;
END
$$;

ALTER TABLE inventory_stock
  DROP CONSTRAINT IF EXISTS inventory_stock_pkey;

ALTER TABLE inventory_stock
  ADD CONSTRAINT inventory_stock_pkey
  PRIMARY KEY (restaurant_id, inventory_item_id, branch_id);

-- The old key's unique index is gone with the constraint. The new key covers
-- restaurant lookups, but keep the branch index that hot paths use.
CREATE INDEX IF NOT EXISTS idx_inventory_stock_branch
  ON inventory_stock (restaurant_id, branch_id);

COMMIT;
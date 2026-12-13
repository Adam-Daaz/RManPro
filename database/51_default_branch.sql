-- ============================================================================
-- RMan — 51_default_branch.sql
-- Ensure every restaurant has a default main branch; backfill null branch_id.
-- ============================================================================

ALTER TABLE branches
  ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT FALSE;

-- One default per restaurant: mark the oldest active branch as default where none is default.
UPDATE branches b
   SET is_default = TRUE
 WHERE NOT EXISTS (SELECT 1 FROM branches b2 WHERE b2.restaurant_id = b.restaurant_id AND b2.is_default = TRUE)
   AND b.id = (SELECT id FROM branches b3 WHERE b3.restaurant_id = b.restaurant_id ORDER BY b3.created_at ASC LIMIT 1);

-- Create a default branch for restaurants that have none.
INSERT INTO branches (restaurant_id, name, is_default, is_active)
SELECT r.id, 'Main', TRUE, TRUE
  FROM restaurants r
 WHERE NOT EXISTS (SELECT 1 FROM branches b WHERE b.restaurant_id = r.id);

-- Backfill orders with null branch_id to the restaurant default branch.
UPDATE orders o
   SET branch_id = (SELECT id FROM branches b WHERE b.restaurant_id = o.restaurant_id AND b.is_default = TRUE LIMIT 1)
 WHERE o.branch_id IS NULL;

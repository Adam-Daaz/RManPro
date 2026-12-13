-- ============================================================================
-- RMan — 46_cost_breakdown.sql
-- Cost breakdown: food vs packaging lines + extra costs (labor, overhead).
-- packaging is tracked as ingredient lines with group='pack'.
-- ============================================================================

ALTER TABLE inventory_usage
  ADD COLUMN IF NOT EXISTS group_type TEXT NOT NULL DEFAULT 'food';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_inventory_usage_group_type'
  ) THEN
    ALTER TABLE inventory_usage
      ADD CONSTRAINT chk_inventory_usage_group_type
      CHECK (group_type IN ('food', 'pack'));
  END IF;
END $$;

ALTER TABLE menu_items
  ADD COLUMN IF NOT EXISTS extra_labor NUMERIC(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS extra_overhead NUMERIC(12, 2) NOT NULL DEFAULT 0;

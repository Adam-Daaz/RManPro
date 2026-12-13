-- ============================================================================
-- RMan — 50_budgets_null_branch_unique.sql
-- Unique constraint must treat NULL branch_id as a single value.
-- ============================================================================

ALTER TABLE budgets DROP CONSTRAINT IF EXISTS budgets_restaurant_id_branch_id_period_category_key;

CREATE UNIQUE INDEX IF NOT EXISTS uq_budgets_rest_branch_period_cat
  ON budgets (restaurant_id, COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), period, category);

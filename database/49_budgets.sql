-- ============================================================================
-- RMan — 49_budgets.sql
-- Budgeting and variance tracking.
-- ============================================================================

CREATE TABLE IF NOT EXISTS budgets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  branch_id UUID REFERENCES branches(id) ON DELETE CASCADE,
  period TEXT NOT NULL,            -- YYYY-MM or YYYY (monthly/yearly)
  category TEXT NOT NULL,         -- revenue, food_cost, labor, overhead
  amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, branch_id, period, category)
);

CREATE INDEX IF NOT EXISTS idx_budgets_restaurant_period
  ON budgets (restaurant_id, period);

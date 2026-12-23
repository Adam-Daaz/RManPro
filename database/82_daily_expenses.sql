-- ============================================================================
-- RMan — 82_daily_expenses.sql
-- Phase 5: direct daily expenses for the daily P&L report.
--
-- The P&L report reads its sales from orders, its cost of goods from the
-- recipes (quantity) and inventory_lots (purchase price), and every other
-- direct cost from this table. Electricity is one category, so the meter
-- difference is entered as an expense and shows as its own line.
-- ============================================================================

CREATE TABLE IF NOT EXISTS daily_expenses (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    branch_id     UUID        REFERENCES branches (id) ON DELETE SET NULL,
    expense_date  DATE        NOT NULL,
    category      TEXT        NOT NULL DEFAULT 'other'
                  CHECK (category IN ('electricity', 'salaries', 'rent', 'utilities',
                                      'supplies', 'maintenance', 'other')),
    amount        NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
    note          TEXT,
    created_by    UUID        REFERENCES staff (id) ON DELETE SET NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_daily_expenses_restaurant_date
  ON daily_expenses (restaurant_id, expense_date, branch_id);
CREATE INDEX IF NOT EXISTS idx_daily_expenses_category
  ON daily_expenses (restaurant_id, category, expense_date);

DROP TRIGGER IF EXISTS trg_daily_expenses_updated_at ON daily_expenses;
CREATE TRIGGER trg_daily_expenses_updated_at
    BEFORE UPDATE ON daily_expenses
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

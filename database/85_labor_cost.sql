-- ============================================================================
-- RMan — 85_labor_cost.sql
-- Labour cost (Atlas phase 3).
--
-- Pay already lives on staff.monthly_salary, and every shift already records
-- opened_at / closed_at, so worked hours need no new table. Two additions:
--
--   * staff.hourly_rate  — an optional rate for a worker paid by the hour.
--                          NULL means monthly_salary ÷ paid hours per month.
--   * the restaurant setting labor_hours_per_month (JSON, default 240) turns a
--     monthly salary into an hourly cost. It is a setting, not a column, so a
--     restaurant can change it without a migration.
--
-- Nothing is stored per day: the labour report multiplies hours by rate on read.
-- ============================================================================

ALTER TABLE staff
    ADD COLUMN IF NOT EXISTS hourly_rate NUMERIC(10, 2);

ALTER TABLE staff DROP CONSTRAINT IF EXISTS staff_hourly_rate_check;
ALTER TABLE staff
    ADD CONSTRAINT staff_hourly_rate_check
    CHECK (hourly_rate IS NULL OR (hourly_rate >= 0 AND hourly_rate <= 10000));

CREATE INDEX IF NOT EXISTS idx_shifts_staff_window
    ON shifts (restaurant_id, staff_id, opened_at DESC);

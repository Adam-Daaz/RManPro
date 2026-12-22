-- ============================================================================
-- RMan — 78_production_unit_warning_minutes.sql
-- A kitchen ticket warning time per production unit (borrowed from URY's
-- "KOT Warning Time"). A bar item may be late after 5 minutes while a grill
-- dish is fine for 20, so one restaurant-wide limit is too coarse.
--
--   warning_minutes = NULL  → use the restaurant limit (alerts.overdue_minutes)
--   warning_minutes = 1..720 → the unit's own limit
--
-- The overdue mail uses the earliest of the two: a unit can warn sooner than
-- the restaurant limit, never later. No new table: the alert reads the unit on
-- each order line (order_items.production_unit_id, already frozen at order time).
-- ============================================================================

ALTER TABLE production_units
    ADD COLUMN IF NOT EXISTS warning_minutes INTEGER;

ALTER TABLE production_units
    DROP CONSTRAINT IF EXISTS production_units_warning_minutes_check;
ALTER TABLE production_units
    ADD CONSTRAINT production_units_warning_minutes_check
    CHECK (warning_minutes IS NULL OR (warning_minutes BETWEEN 1 AND 720));

-- ============================================================================
-- RMan — 48_loyalty_accrual.sql
-- Automatic loyalty accrual on order completion.
-- loyalty_accrued_at guards against double-counting.
-- loyalty_earn_rate: points per currency unit (default 1).
-- ============================================================================

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS loyalty_accrued_at TIMESTAMPTZ;

ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS loyalty_earn_rate NUMERIC(12, 4) NOT NULL DEFAULT 1;

-- ============================================================================
-- RMan — 76_cancel_default_mode.sql
-- A cancel after confirmation must return the materials or count them as
-- waste. Most reasons point at one of the two: a kitchen mistake or a quality
-- problem throws the food away, while a wrong order usually goes back. The
-- default only preselects that choice in the dialog; the server still requires
-- an explicit mode in the request.
--
--   default_mode = 'return' | 'waste' | NULL (no preselection)
-- ============================================================================

ALTER TABLE cancel_reasons
    ADD COLUMN IF NOT EXISTS default_mode TEXT;

ALTER TABLE cancel_reasons
    DROP CONSTRAINT IF EXISTS cancel_reasons_default_mode_check;
ALTER TABLE cancel_reasons
    ADD CONSTRAINT cancel_reasons_default_mode_check
    CHECK (default_mode IS NULL OR default_mode IN ('return', 'waste'));

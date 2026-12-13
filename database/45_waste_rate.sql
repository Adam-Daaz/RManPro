-- ============================================================================
-- RMan — 45_waste_rate.sql
-- Prep waste on recipes (waste rate). Applied on top of ingredient cost.
-- v_menu_item_cost stays ingredient-only; waste_rate_pct is applied in backend.
-- ============================================================================

ALTER TABLE menu_items
  ADD COLUMN IF NOT EXISTS waste_rate_pct NUMERIC(5, 2) NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_menu_items_waste_rate_pct'
  ) THEN
    ALTER TABLE menu_items
      ADD CONSTRAINT chk_menu_items_waste_rate_pct
      CHECK (waste_rate_pct >= 0 AND waste_rate_pct <= 100);
  END IF;
END $$;

-- M11: promotions engine extensions.

ALTER TABLE discounts
  ADD COLUMN IF NOT EXISTS auto_apply BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS days_of_week INTEGER[],
  ADD COLUMN IF NOT EXISTS start_time TIME,
  ADD COLUMN IF NOT EXISTS end_time TIME,
  ADD COLUMN IF NOT EXISTS buy_qty INTEGER CHECK (buy_qty IS NULL OR buy_qty > 0),
  ADD COLUMN IF NOT EXISTS get_qty INTEGER CHECK (get_qty IS NULL OR get_qty > 0),
  ADD COLUMN IF NOT EXISTS promotion_kind TEXT NOT NULL DEFAULT 'manual'
    CHECK (promotion_kind IN ('manual', 'happy_hour', 'bogo', 'combo', 'auto'));

CREATE INDEX IF NOT EXISTS idx_discounts_auto ON discounts (restaurant_id, auto_apply, is_active);
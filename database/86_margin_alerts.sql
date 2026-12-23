-- ============================================================================
-- RMan — 86_margin_alerts.sql
-- Margin guardrails (Atlas phase 4).
--
-- A manager sets the margin a menu item must keep. When the real margin (from
-- the recipe cost at the last purchase price) falls under it, one open alert
-- stands for that item with the number and a suggested price. The alert clears
-- when the margin is healthy again.
--
--   * target_margin_pct = NULL → the item is not watched.
--   * one open alert per item, enforced by a partial unique index.
-- ============================================================================

ALTER TABLE menu_items
    ADD COLUMN IF NOT EXISTS target_margin_pct NUMERIC(5, 2);

ALTER TABLE menu_items DROP CONSTRAINT IF EXISTS menu_items_target_margin_check;
ALTER TABLE menu_items
    ADD CONSTRAINT menu_items_target_margin_check
    CHECK (target_margin_pct IS NULL OR (target_margin_pct >= 0 AND target_margin_pct < 100));

CREATE TABLE IF NOT EXISTS margin_alerts (
    id              UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id   UUID          NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    menu_item_id    UUID          NOT NULL REFERENCES menu_items (id) ON DELETE CASCADE,
    price           NUMERIC(12, 2) NOT NULL,
    cost            NUMERIC(12, 4) NOT NULL,
    margin_pct      NUMERIC(6, 2)  NOT NULL,
    target_pct      NUMERIC(5, 2)  NOT NULL,
    suggested_price NUMERIC(12, 2) NOT NULL,
    status          TEXT          NOT NULL DEFAULT 'open'
                    CHECK (status IN ('open', 'resolved')),
    created_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
    resolved_at     TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_margin_alerts_open
    ON margin_alerts (menu_item_id)
    WHERE status = 'open';

CREATE INDEX IF NOT EXISTS idx_margin_alerts_restaurant
    ON margin_alerts (restaurant_id, status, created_at DESC);

DROP TRIGGER IF EXISTS trg_margin_alerts_updated_at ON margin_alerts;
CREATE TRIGGER trg_margin_alerts_updated_at BEFORE UPDATE ON margin_alerts
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

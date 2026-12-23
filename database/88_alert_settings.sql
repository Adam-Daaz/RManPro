-- ============================================================================
-- RMan — 88_alert_settings.sql
-- Atlas phase 7: manager alerts and their cooldown.
--
-- One row per sent alert. The cooldown is a read of this table: the same kind
-- for the same subject (an order, a table, a shift, an item, a menu item) is
-- not mailed again inside the window. The table is also the history the owner
-- can read later, so a quiet email night is explainable.
--
-- Settings stay in restaurants.settings.alerts (cooldown_minutes, the trigger
-- switches and the service-request limit); no new column is needed for them.
-- ============================================================================

CREATE TABLE IF NOT EXISTS alert_log (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    kind          TEXT        NOT NULL
                  CHECK (kind IN ('late_ticket', 'service_request', 'cash_short', 'low_stock', 'margin')),
    subject_key   TEXT        NOT NULL,
    channel       TEXT        NOT NULL DEFAULT 'mail',
    detail        JSONB,
    sent_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_alert_log_cooldown
    ON alert_log (restaurant_id, kind, subject_key, sent_at DESC);

CREATE INDEX IF NOT EXISTS idx_alert_log_recent
    ON alert_log (restaurant_id, sent_at DESC);

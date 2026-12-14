-- ============================================================================
-- RMan — 55_error_log.sql
-- Recent server errors were only kept in memory, so a restart or a deploy
-- erased them before anyone could read the cause. Store them so the dashboard
-- can list them and mark them as handled.
-- ============================================================================

CREATE TABLE IF NOT EXISTS error_log (
    id            BIGSERIAL PRIMARY KEY,
    restaurant_id UUID REFERENCES restaurants(id) ON DELETE CASCADE,
    at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    method        TEXT,
    path          TEXT,
    status        INTEGER,
    message       TEXT,
    resolved_at   TIMESTAMPTZ,
    resolved_by   UUID
);

CREATE INDEX IF NOT EXISTS idx_error_log_recent
    ON error_log (restaurant_id, at DESC);

CREATE INDEX IF NOT EXISTS idx_error_log_open
    ON error_log (restaurant_id)
    WHERE resolved_at IS NULL;

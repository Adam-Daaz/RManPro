-- 107_tenant_metrics_windows.sql — durable per-tenant request metrics.
--
-- One row per tenant per one-minute window. The flusher adds the counters
-- atomically, so several server instances can write the same window. Duration
-- is kept as 12 histogram buckets instead of raw samples.

CREATE TABLE IF NOT EXISTS tenant_metrics_windows (
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    window_start  TIMESTAMPTZ NOT NULL,
    requests      BIGINT      NOT NULL DEFAULT 0,
    errors_5xx    BIGINT      NOT NULL DEFAULT 0,
    rate_limited  BIGINT      NOT NULL DEFAULT 0,
    b0            BIGINT      NOT NULL DEFAULT 0,
    b1            BIGINT      NOT NULL DEFAULT 0,
    b2            BIGINT      NOT NULL DEFAULT 0,
    b3            BIGINT      NOT NULL DEFAULT 0,
    b4            BIGINT      NOT NULL DEFAULT 0,
    b5            BIGINT      NOT NULL DEFAULT 0,
    b6            BIGINT      NOT NULL DEFAULT 0,
    b7            BIGINT      NOT NULL DEFAULT 0,
    b8            BIGINT      NOT NULL DEFAULT 0,
    b9            BIGINT      NOT NULL DEFAULT 0,
    b10           BIGINT      NOT NULL DEFAULT 0,
    b11           BIGINT      NOT NULL DEFAULT 0,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (restaurant_id, window_start)
);

CREATE INDEX IF NOT EXISTS idx_tenant_metrics_windows_start
    ON tenant_metrics_windows (window_start);

ALTER TABLE tenant_metrics_windows ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_metrics_windows FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON tenant_metrics_windows;
CREATE POLICY tenant_isolation ON tenant_metrics_windows
    FOR ALL
    USING (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid)
    WITH CHECK (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid);

-- Metrics alerts share the alert_log cooldown with manager alerts.
ALTER TABLE alert_log DROP CONSTRAINT IF EXISTS alert_log_kind_check;
ALTER TABLE alert_log ADD CONSTRAINT alert_log_kind_check CHECK (
    kind IN (
        'late_ticket', 'service_request', 'cash_short', 'low_stock', 'margin',
        'metrics_high_5xx_rate', 'metrics_high_p95_ms', 'metrics_frequent_429'
    )
);

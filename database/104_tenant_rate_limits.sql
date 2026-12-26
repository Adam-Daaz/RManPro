-- 104_tenant_rate_limits.sql — durable per-tenant rate limit buckets and quotas.
--
-- Buckets live in the database so a restart or a second app instance keeps the
-- same count. A tenant may override the default limit in tenant_quotas.

CREATE TABLE IF NOT EXISTS tenant_rate_buckets (
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    window_start  TIMESTAMPTZ NOT NULL,
    count         INTEGER     NOT NULL DEFAULT 0,
    window_ms     INTEGER     NOT NULL,
    PRIMARY KEY (restaurant_id, window_start)
);

ALTER TABLE tenant_rate_buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_rate_buckets FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON tenant_rate_buckets;
CREATE POLICY tenant_isolation ON tenant_rate_buckets
    FOR ALL
    USING (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid)
    WITH CHECK (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid);

CREATE INDEX IF NOT EXISTS idx_tenant_rate_buckets_window
    ON tenant_rate_buckets (window_start);

CREATE TABLE IF NOT EXISTS tenant_quotas (
    restaurant_id       UUID PRIMARY KEY REFERENCES restaurants (id) ON DELETE CASCADE,
    requests_per_window INTEGER     NOT NULL CHECK (requests_per_window > 0),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE tenant_quotas ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_quotas FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON tenant_quotas;
CREATE POLICY tenant_isolation ON tenant_quotas
    FOR ALL
    USING (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid)
    WITH CHECK (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid);

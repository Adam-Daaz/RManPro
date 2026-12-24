-- 99_tenant_api_keys.sql — tenant-scoped integration credentials and webhook secrets

CREATE TABLE IF NOT EXISTS tenant_api_keys (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    name          TEXT        NOT NULL,
    key_prefix    TEXT        NOT NULL,
    key_hash      TEXT        NOT NULL,
    scopes        TEXT[]      NOT NULL DEFAULT '{}',
    webhook_secret TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at    TIMESTAMPTZ
);

ALTER TABLE tenant_api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_api_keys FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON tenant_api_keys;
CREATE POLICY tenant_isolation ON tenant_api_keys
    FOR ALL
    USING (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid)
    WITH CHECK (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid);

CREATE INDEX IF NOT EXISTS idx_tenant_api_keys_restaurant ON tenant_api_keys (restaurant_id, created_at DESC);

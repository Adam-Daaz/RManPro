-- 101_tenant_feature_flags.sql — tenant-scoped feature flags

CREATE TABLE IF NOT EXISTS tenant_feature_flags (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    key           TEXT        NOT NULL,
    enabled       BOOLEAN     NOT NULL DEFAULT FALSE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT tenant_feature_flags_unique UNIQUE (restaurant_id, key)
);

ALTER TABLE tenant_feature_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_feature_flags FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON tenant_feature_flags;
CREATE POLICY tenant_isolation ON tenant_feature_flags
    FOR ALL
    USING (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid)
    WITH CHECK (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid);

CREATE INDEX IF NOT EXISTS idx_tenant_feature_flags_restaurant ON tenant_feature_flags (restaurant_id, key);

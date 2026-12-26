-- 105_tenant_api_key_lifecycle.sql — expiry, last use, rotation and webhook
-- secret grace period for tenant API keys.

ALTER TABLE tenant_api_keys ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE tenant_api_keys ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMPTZ;
ALTER TABLE tenant_api_keys ADD COLUMN IF NOT EXISTS revoked_reason TEXT;
ALTER TABLE tenant_api_keys ADD COLUMN IF NOT EXISTS rotated_from UUID REFERENCES tenant_api_keys (id) ON DELETE SET NULL;
ALTER TABLE tenant_api_keys ADD COLUMN IF NOT EXISTS previous_webhook_secret TEXT;
ALTER TABLE tenant_api_keys ADD COLUMN IF NOT EXISTS previous_secret_expires_at TIMESTAMPTZ;

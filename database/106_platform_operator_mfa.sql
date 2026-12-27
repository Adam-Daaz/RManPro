-- 106_platform_operator_mfa.sql — mandatory MFA and login lockout for platform
-- operators. Platform operators sign in on /api/platform/login; the shared
-- TENANT_PROVISION_SECRET header is no longer accepted.

ALTER TABLE platform_operators
    ADD COLUMN IF NOT EXISTS failed_login_attempts INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS mfa_secret TEXT,
    ADD COLUMN IF NOT EXISTS mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS mfa_verified_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS platform_mfa_recovery_codes (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    operator_id UUID        NOT NULL REFERENCES platform_operators(id) ON DELETE CASCADE,
    code_hash   TEXT        NOT NULL,
    used_at     TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_platform_mfa_recovery_operator
    ON platform_mfa_recovery_codes (operator_id);

-- 102_platform_operators.sql — cross-tenant support operators.
--
-- Platform operators are not restaurant staff: they live in their own table so
-- no tenant row carries a cross-tenant account. They sign in on
-- /api/platform/login and their actions are written to audit_log.

CREATE TABLE IF NOT EXISTS platform_operators (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name          TEXT        NOT NULL,
    phone         TEXT        NOT NULL UNIQUE,
    password_hash TEXT        NOT NULL,
    is_active     BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_platform_operators_phone ON platform_operators (phone);

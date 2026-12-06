-- ============================================================================
-- RMan — 19_zatca_csid.sql
-- بيانات onboarding ZATCA (CSID) + تتبع إعادة المحاولة (backoff) للإرسال.
-- ============================================================================

CREATE TABLE IF NOT EXISTS zatca_credentials (
    restaurant_id    UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    environment      TEXT        NOT NULL CHECK (environment IN ('sandbox', 'simulation', 'production')),
    csid             TEXT        NOT NULL,
    certificate_pem  TEXT,
    onboarded_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    status           TEXT        NOT NULL DEFAULT 'active'
                     CHECK (status IN ('active', 'revoked', 'expired')),
    PRIMARY KEY (restaurant_id, environment)
);

ALTER TABLE invoice_submissions
    ADD COLUMN IF NOT EXISTS environment        TEXT        NOT NULL DEFAULT 'sandbox',
    ADD COLUMN IF NOT EXISTS csid               TEXT,
    ADD COLUMN IF NOT EXISTS zatca_uuid        TEXT,
    ADD COLUMN IF NOT EXISTS response_code      TEXT,
    ADD COLUMN IF NOT EXISTS response_message   TEXT,
    ADD COLUMN IF NOT EXISTS signed_xml_hash    TEXT,
    ADD COLUMN IF NOT EXISTS next_retry_at      TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS backoff_seconds    INTEGER     NOT NULL DEFAULT 0;
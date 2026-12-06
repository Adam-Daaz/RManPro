-- ============================================================================
-- RMan — 20_zatca_production.sql
-- ZATCA: CSID types, certificate expiry, compliance request tracking,
-- invoice counter (ICV), previous invoice hash (PIH), and submission signature.
-- ============================================================================

ALTER TABLE zatca_credentials
    ADD COLUMN IF NOT EXISTS csid_type TEXT NOT NULL DEFAULT 'compliance'
        CHECK (csid_type IN ('compliance', 'production')),
    ADD COLUMN IF NOT EXISTS compliance_request_id TEXT,
    ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS issuer TEXT;

ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS invoice_counter INTEGER,
    ADD COLUMN IF NOT EXISTS previous_invoice_hash TEXT;

ALTER TABLE invoice_submissions
    ADD COLUMN IF NOT EXISTS signature TEXT,
    ADD COLUMN IF NOT EXISTS compliance_status TEXT;
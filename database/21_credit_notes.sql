-- ============================================================================
-- RMan — 21_credit_notes.sql
-- تمييز فاتورة/إشعار دائن/إشعار مدين على orders.
-- ============================================================================

ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS document_type TEXT NOT NULL DEFAULT 'invoice'
        CHECK (document_type IN ('invoice', 'credit_note', 'debit_note'));
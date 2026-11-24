-- ============================================================================
-- RMan — 09_invoices_zatca.sql
-- ترقيم الفواتير بلا فجوات (§16.6)، سجل إرسال هيئة الزكاة (§16.5)،
-- وحقول الفاتورة على orders.
-- يعتمد على 01_schema.sql.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- invoice_sequences — تسلسل لكل فرع/سنة
-- ----------------------------------------------------------------------------
CREATE TABLE invoice_sequences (
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    year          INTEGER     NOT NULL CHECK (year BETWEEN 2000 AND 2100),
    prefix        TEXT        NOT NULL DEFAULT '',
    next_number   INTEGER     NOT NULL DEFAULT 1 CHECK (next_number > 0),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (restaurant_id, year)
);

-- التخصيص داخل transaction: قفل الصف ثم زيادة — بلا فجوات ولا تكرار (§16.6).
-- p_prefix يُعتمد عند إنشاء تسلسل السنة أول مرة فقط؛ لا يُغيَّر وسط السنة
-- حتى لا يتغيّر ترقيم الفواتير الصادرة.
CREATE OR REPLACE FUNCTION allocate_invoice_number(
    p_restaurant_id UUID,
    p_year          INTEGER,
    p_prefix        TEXT DEFAULT NULL
) RETURNS TEXT
LANGUAGE plpgsql AS $$
DECLARE
    v_prefix TEXT;
    v_number INTEGER;
BEGIN
    INSERT INTO invoice_sequences (restaurant_id, year, prefix)
    VALUES (p_restaurant_id, p_year, COALESCE(p_prefix, p_year::TEXT || '-'))
    ON CONFLICT (restaurant_id, year) DO NOTHING;

    SELECT prefix, next_number
      INTO v_prefix, v_number
      FROM invoice_sequences
     WHERE restaurant_id = p_restaurant_id AND year = p_year
       FOR UPDATE;

    UPDATE invoice_sequences
       SET next_number = v_number + 1,
           updated_at  = now()
     WHERE restaurant_id = p_restaurant_id AND year = p_year;

    RETURN v_prefix || lpad(v_number::TEXT, 6, '0');
END;
$$;

-- ----------------------------------------------------------------------------
-- invoice_submissions — محاولات الإرسال للهيئة (صف واحد لكل مرحلة/فاتورة)
-- ----------------------------------------------------------------------------
CREATE TABLE invoice_submissions (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    order_id      UUID        NOT NULL REFERENCES orders (id) ON DELETE RESTRICT,
    invoice_uuid  UUID        NOT NULL,
    phase         TEXT        NOT NULL
                  CHECK (phase IN ('generation', 'clearance', 'reporting')),
    status        TEXT        NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'sent', 'accepted', 'warning', 'rejected')),
    attempts      INTEGER     NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_error    TEXT,
    xml_hash      TEXT,
    submitted_at  TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT invoice_submissions_unique_phase UNIQUE (order_id, phase)
);

CREATE INDEX idx_invoice_submissions_status
    ON invoice_submissions (restaurant_id, status, created_at DESC);
CREATE INDEX idx_invoice_submissions_uuid ON invoice_submissions (invoice_uuid);

CREATE TRIGGER trg_invoice_submissions_updated_at BEFORE UPDATE ON invoice_submissions
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- حقول الفاتورة على orders (§16.5)
-- ----------------------------------------------------------------------------
ALTER TABLE orders
    ADD COLUMN invoice_number   TEXT,
    ADD COLUMN invoice_uuid     UUID,
    ADD COLUMN invoice_hash     TEXT,
    ADD COLUMN qr_payload       TEXT,
    ADD COLUMN invoice_type     TEXT
        CHECK (invoice_type IN ('simplified', 'standard')),
    ADD COLUMN buyer_name       TEXT,
    ADD COLUMN buyer_vat_number TEXT,
    ADD COLUMN issued_at        TIMESTAMPTZ,
    ADD COLUMN credit_note_of   UUID REFERENCES orders (id) ON DELETE SET NULL;

-- رقم الفاتورة فريد داخل الفرع، وفارغ للطلبات غير المفوترة.
CREATE UNIQUE INDEX uq_orders_invoice_number
    ON orders (restaurant_id, invoice_number) WHERE invoice_number IS NOT NULL;
CREATE INDEX idx_orders_issued_at ON orders (restaurant_id, issued_at DESC)
    WHERE issued_at IS NOT NULL;

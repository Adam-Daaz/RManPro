-- ============================================================================
-- RMan — 12_printing.sql
-- طابور الطباعة الحرارية (§16.10).
-- يعتمد على 01_schema.sql.
-- ============================================================================

CREATE TABLE print_jobs (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    type          TEXT        NOT NULL
                  CHECK (type IN ('kitchen_ticket', 'receipt', 'credit_note', 'shift_report')),
    order_id      UUID        REFERENCES orders (id) ON DELETE SET NULL,
    station       TEXT        NOT NULL DEFAULT 'cashier'
                  CHECK (station IN ('kitchen', 'bar', 'cashier')),
    -- snapshot المحتوى وقت الإنشاء: الطبع لا يعيد قراءة الماستر.
    payload       JSONB       NOT NULL,
    status        TEXT        NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued', 'printing', 'printed', 'failed', 'cancelled')),
    attempts      INTEGER     NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_error    TEXT,
    printer_name  TEXT,
    reprint_count INTEGER     NOT NULL DEFAULT 0 CHECK (reprint_count >= 0),
    reprint_reason TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    printed_at    TIMESTAMPTZ,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT print_jobs_printed_at CHECK (status <> 'printed' OR printed_at IS NOT NULL),
    -- إعادة الطباعة تحتاج سببًا بعد المرة الأولى (§16.10).
    CONSTRAINT print_jobs_reprint_reason
        CHECK (reprint_count = 0 OR reprint_reason IS NOT NULL)
);

-- طابور الـ agent: المهام المعلّقة لكل فرع بالترتيب.
CREATE INDEX idx_print_jobs_queue
    ON print_jobs (restaurant_id, status, created_at) WHERE status = 'queued';
CREATE INDEX idx_print_jobs_order ON print_jobs (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX idx_print_jobs_failed
    ON print_jobs (restaurant_id, created_at DESC) WHERE status = 'failed';

CREATE TRIGGER trg_print_jobs_updated_at BEFORE UPDATE ON print_jobs
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

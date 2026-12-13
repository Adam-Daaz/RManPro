-- ============================================================================
-- RMan — 41_ops_followups.sql
-- 1) سبب الفرق عند إغلاق الوردية: رقم بلا تفسير لا يُراجع.
-- 2) علامة على الطلب بعد إرسال تنبيه التأخير، حتى لا يتكرر كل دقيقة.
-- ============================================================================

ALTER TABLE shifts ADD COLUMN IF NOT EXISTS difference_note TEXT;

ALTER TABLE orders ADD COLUMN IF NOT EXISTS overdue_notified_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_orders_overdue_pending
    ON orders (restaurant_id, created_at)
    WHERE overdue_notified_at IS NULL
      AND status IN ('pending', 'confirmed', 'preparing');

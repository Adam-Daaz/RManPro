-- ============================================================================
-- RMan — 80_prep_time.sql
-- زمن التحضير الفعلي لكل بند (borrowed from URY's production_time).
--
-- القواعد:
--   * prep_seconds يُكتب مرة واحدة عند انتقال البند إلى ready، من preparing_at
--     (أو created_at إن لم يمر بـ preparing). إعادة الفتح تمسحه.
--   * ready_at موجود من 71_item_status.sql؛ لا نكرره.
--   * بنود قديمة صارت ready قبل هذه الهجرة تُحسب لها القيمة الآن من أوقاتها.
-- ============================================================================

ALTER TABLE order_items
    ADD COLUMN IF NOT EXISTS prep_seconds INTEGER;

ALTER TABLE order_items DROP CONSTRAINT IF EXISTS order_items_prep_seconds_check;
ALTER TABLE order_items
    ADD CONSTRAINT order_items_prep_seconds_check
    CHECK (prep_seconds IS NULL OR prep_seconds >= 0);

UPDATE order_items
   SET prep_seconds = GREATEST(
           0,
           FLOOR(EXTRACT(EPOCH FROM (ready_at - COALESCE(preparing_at, created_at))))::int
       )
 WHERE ready_at IS NOT NULL
   AND prep_seconds IS NULL;

CREATE INDEX IF NOT EXISTS idx_order_items_ready
    ON order_items (restaurant_id, ready_at)
    WHERE ready_at IS NOT NULL;

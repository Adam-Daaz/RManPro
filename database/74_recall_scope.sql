-- ============================================================================
-- RMan — 74_recall_scope.sql
-- الاسترجاع: إرجاع الطلب كاملًا أو بنودًا محددة، بسبب واضح.
--
-- القواعد:
--   * نفس جدول cancel_reasons يخدم الإلغاء والاسترجاع، وعمود usage يحدد
--     أين يظهر السبب: cancel / recall / both. لا جدول ولا صفحة جديدة.
--   * سبب الإرجاع يُحفظ في سجل الطلب وسجل البند (reason_code)، بجانب
--     الملاحظة الحرة، فلا يتغيّر تقرير قديم عند إعادة تسمية السبب.
--   * أسباب الإرجاع الافتراضية تُضاف لكل مطعم موجود، ولا تمس أسباب الإلغاء.
--   * الشيف يرى في شاشة المطبخ أسباب الإرجاع فقط (usage = recall أو both).
-- ============================================================================

ALTER TABLE cancel_reasons
    ADD COLUMN IF NOT EXISTS usage TEXT NOT NULL DEFAULT 'cancel';

-- الأسباب التي كانت موجودة قبل هذا الترحيل أسباب إلغاء، فتبقى كذلك ولا تظهر
-- في نافذة الاسترجاع.
UPDATE cancel_reasons SET usage = 'cancel' WHERE usage = 'both' AND code NOT LIKE 'recall_%';

ALTER TABLE cancel_reasons DROP CONSTRAINT IF EXISTS cancel_reasons_usage_check;
ALTER TABLE cancel_reasons
    ADD CONSTRAINT cancel_reasons_usage_check
    CHECK (usage IN ('cancel', 'recall', 'both'));

ALTER TABLE order_status_log
    ADD COLUMN IF NOT EXISTS reason_code TEXT;

ALTER TABLE order_item_status_log
    ADD COLUMN IF NOT EXISTS reason_code TEXT;

-- ---------------------------------------------------------------------------
-- أسباب الإرجاع الافتراضية — تُضاف مرة واحدة لكل مطعم، بلا مساس بالإلغاء.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION ensure_default_recall_reasons(p_restaurant_id UUID)
RETURNS INTEGER AS $$
DECLARE
    created INTEGER := 0;
BEGIN
    INSERT INTO cancel_reasons
        (restaurant_id, code, name, name_en, requires_manager, sort_order, usage)
    VALUES
        (p_restaurant_id, 'recall_cold',        'بارد — يحتاج إعادة تحضير', 'Cold — needs remaking',       FALSE, 11, 'recall'),
        (p_restaurant_id, 'recall_wrong_item',  'صنف خاطئ',                 'Wrong item',                  FALSE, 12, 'recall'),
        (p_restaurant_id, 'recall_quality',     'مشكلة جودة',               'Quality problem',             TRUE,  13, 'recall'),
        (p_restaurant_id, 'recall_complaint',   'شكوى زبون',                'Customer complaint',          FALSE, 14, 'recall'),
        (p_restaurant_id, 'recall_other',       'سبب آخر',                  'Other reason',                FALSE, 15, 'recall')
    ON CONFLICT (restaurant_id, lower(code)) DO NOTHING;
    GET DIAGNOSTICS created = ROW_COUNT;
    RETURN created;
END;
$$ LANGUAGE plpgsql;

-- backfill: أسباب لكل مطعم موجود.
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN SELECT id FROM restaurants LOOP
        PERFORM ensure_default_recall_reasons(r.id);
    END LOOP;
END $$;

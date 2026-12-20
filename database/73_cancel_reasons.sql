-- ============================================================================
-- RMan — 73_cancel_reasons.sql
-- أسباب إلغاء البند: قائمة واحدة لكل مطعم يختار منها الشيف أو الكاشير بدل
-- كتابة نص حر في كل مرة، فتصلح التقارير للمقارنة بين الأسباب.
--
-- القواعد:
--   * الكود ثابت (a-z, 0-9, _) لأنه مفتاح التقارير، والاسم يُترجم (ar/en).
--   * requires_manager = true يعني أن الإلغاء بهذا السبب يحتاج مديرًا؛
--     الخادم يرفضه من دور دونه.
--   * order_items.cancel_reason يبقى نصًا حرًا (ملاحظة)، والكود في عمود مستقل
--     حتى لا يتغيّر تقرير قديم عند إعادة تسمية السبب.
--   * الإلغاء لا يصبح مستحيلًا لو حُذف السبب: الكود عمود نصي بلا مفتاح أجنبي.
-- ============================================================================

CREATE TABLE IF NOT EXISTS cancel_reasons (
    id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id    UUID        NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
    code             TEXT        NOT NULL CHECK (code ~ '^[a-z0-9_]{2,40}$'),
    name             TEXT        NOT NULL CHECK (length(btrim(name)) > 0),
    name_en          TEXT,
    requires_manager BOOLEAN     NOT NULL DEFAULT FALSE,
    is_active        BOOLEAN     NOT NULL DEFAULT TRUE,
    sort_order       INTEGER     NOT NULL DEFAULT 0,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_cancel_reasons_code
    ON cancel_reasons (restaurant_id, lower(code));

CREATE INDEX IF NOT EXISTS idx_cancel_reasons_restaurant
    ON cancel_reasons (restaurant_id, is_active, sort_order);

DROP TRIGGER IF EXISTS trg_cancel_reasons_updated_at ON cancel_reasons;
CREATE TRIGGER trg_cancel_reasons_updated_at BEFORE UPDATE ON cancel_reasons
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE order_items
    ADD COLUMN IF NOT EXISTS cancel_reason_code TEXT;

CREATE INDEX IF NOT EXISTS idx_order_items_cancel_reason
    ON order_items (restaurant_id, cancel_reason_code)
    WHERE cancel_reason_code IS NOT NULL;

-- ---------------------------------------------------------------------------
-- الأسباب الافتراضية — تُضاف مرة واحدة فقط إن لم يكن للمطعم أسباب.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION ensure_default_cancel_reasons(p_restaurant_id UUID)
RETURNS INTEGER AS $$
DECLARE
    created INTEGER := 0;
BEGIN
    IF EXISTS (SELECT 1 FROM cancel_reasons WHERE restaurant_id = p_restaurant_id) THEN
        RETURN 0;
    END IF;

    INSERT INTO cancel_reasons
        (restaurant_id, code, name, name_en, requires_manager, sort_order)
    VALUES
        (p_restaurant_id, 'customer_changed', 'العميل غيّر رأيه', 'Customer changed their mind', FALSE, 1),
        (p_restaurant_id, 'wrong_order',      'طلب خاطئ',         'Wrong order taken',            FALSE, 2),
        (p_restaurant_id, 'out_of_stock',     'نفدت الكمية',      'Out of stock',                 FALSE, 3),
        (p_restaurant_id, 'kitchen_error',    'خطأ في المطبخ',    'Kitchen mistake',              FALSE, 4),
        (p_restaurant_id, 'quality',          'مشكلة جودة',       'Quality problem',              TRUE,  5),
        (p_restaurant_id, 'other',            'سبب آخر',          'Other reason',                 FALSE, 6);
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
        PERFORM ensure_default_cancel_reasons(r.id);
    END LOOP;
END $$;

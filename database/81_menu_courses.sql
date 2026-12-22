-- ============================================================================
-- RMan — 81_menu_courses.sql
-- الكورس (course) وترتيب عرضه لكل صنف منيو (borrowed from URY's Menu Course).
--
-- القواعد:
--   * course تصنيف فقط: نص حر قصير يكتبه المدير ("مقبلات"، "أطباق رئيسية").
--     لا إطلاق تلقائي للكورس ولا ربط بحالة البند — URY نفسه لا يفعله.
--   * course_sort يرتّب الكورسات والأصناف داخل الكورس في شاشة الكاشير.
--   * النص الفارغ يُخزَّن NULL، فلا يظهر كورس باسم فارغ في الفلاتر.
-- ============================================================================

ALTER TABLE menu_items
    ADD COLUMN IF NOT EXISTS course TEXT;

ALTER TABLE menu_items
    ADD COLUMN IF NOT EXISTS course_sort INTEGER NOT NULL DEFAULT 0;

UPDATE menu_items
   SET course = NULL
 WHERE course IS NOT NULL
   AND btrim(course) = '';

ALTER TABLE menu_items DROP CONSTRAINT IF EXISTS menu_items_course_check;
ALTER TABLE menu_items
    ADD CONSTRAINT menu_items_course_check
    CHECK (course IS NULL OR char_length(btrim(course)) BETWEEN 1 AND 40);

CREATE INDEX IF NOT EXISTS idx_menu_items_course
    ON menu_items (restaurant_id, category_id, course_sort)
    WHERE is_active = TRUE AND course IS NOT NULL;

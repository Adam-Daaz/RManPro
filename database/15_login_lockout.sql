-- ============================================================================
-- 15_login_lockout.sql — قفل محاولات الدخول
-- يمنع تخمين PIN/كلمة السر عبر عدّاد لكل موظف، مستقلاً عن rate limit العام.
-- ============================================================================

ALTER TABLE staff
    ADD COLUMN IF NOT EXISTS failed_login_attempts INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;

-- البحث عن الحساب المقفل يتم بـ phone، وهذا الفهرس موجود مسبقاً
-- (staff_phone_unique_per_restaurant)، فلا حاجة لفهرس جديد.

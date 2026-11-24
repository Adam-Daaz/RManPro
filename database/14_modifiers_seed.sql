-- ============================================================================
-- RMan — 14_modifiers_seed.sql
-- بيانات تجريبية: مجموعة إضافات + خيار (للتطوير/الاختبارات). Idempotent.
-- تُطبَّق بعد 10_modifiers.sql (الجداول موجودة). ON CONFLICT DO NOTHING.
-- ============================================================================

INSERT INTO modifier_groups (id, restaurant_id, name, selection_type, min_select, max_select, is_active)
VALUES ('f0000000-0000-0000-0000-000000000001',
        'a0000000-0000-0000-0000-000000000001',
        'الحجم', 'single', 0, 1, TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO modifiers (id, restaurant_id, group_id, name, price_delta, is_available)
VALUES ('f1000000-0000-0000-0000-000000000001',
        'a0000000-0000-0000-0000-000000000001',
        'f0000000-0000-0000-0000-000000000001',
        'كبير', 5.00, TRUE)
ON CONFLICT (id) DO NOTHING;

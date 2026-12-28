# خطة متابعات 2 (10 اقتراحات) — 0.951.1 → 0.961.0

فرع العمل: `beam` → `origin/beam`. لا دمج إلى `main`، لا بوابة دفع.

## قواعد
- مرحلة واحدة = commit واحد + push.
- كل مرحلة: كود + اختبارات + lint + bump version + changelog (ar/en).
- لا تغييرات في الإنتاج بدون موافقة (النشر يبقى مؤجَّلاً).

## ترتيب التنفيذ
13 → 14 → 15 → 16 → 17 → 18 → 19 → 20 → 21 → 22

---

## المرحلة 13 — تحقق بريد للـ SaaS signup (0.952.0)
- إضافة token تحقق + انتهاء صلاحية في staff/restaurants.
- إرسال بريد تحقق عند signup (reuse email service).
- login يرفض حتى التحقق (أو auto-activate اختياري).
- اختبارات: signup يخلق token؛ verify يفعّل؛ token منتهي يُرفض.

## المرحلة 14 — معالج onboarding (0.953.0)
- Wizard: اسم المطعم، عملة، ضريبة، فرع افتراضي، tables count.
- إنشاء defaults داخل transaction (branches + tables + settings).
- اختبارات: signup ينشئ branch/tables؛ إعدادات محفوظة.

## المرحلة 15 — تذكيرات للضيوف (0.954.0)
- إضافة guest_email/guest_phone (موجود phone) + حقل email اختياري.
- sendReservationReminders يرسل للضيف إن وُجد email.
- إعداد reservation_reminder_hours (موجود).
- اختبارات: reminder يُرسل للضيف؛ no duplicate.

## المرحلة 16 — service requests real-time على KDS (0.955.0)
- WebSocket push عند إنشاء/إغلاق service request.
- KDS يحدّث لوحة service requests بدون refresh.
- اختبارات: broadcast event؛ KDS يعرض.

## المرحلة 17 — تحليل no-show (0.956.0)
- UI chart (count/rate/by day/by branch) على reservations page.
- endpoint موجود (no-show-report) — إضافة filters.
- اختبارات: report counts.

## المرحلة 18 — badge KOT (إلغاء/إضافة) في KDS (0.957.0)
- KDS يعرض badge استنادًا إلى print job payload أو item status.
- i18n keys ar/en/ur.
- اختبارات DOM.

## المرحلة 19 — تتبع الاشتراك (يدوي) (0.958.0)
- حقول plan/status في restaurants (manual).
- feature flags per tenant (موجود) — ربط بالخطة.
- UI admin (read-only) + API.
- لا بوابة دفع.

## المرحلة 20 — تقوية restore drill (0.959.0)
- فحص all tenant tables (not only orders).
- monthly purge drill (archived tenants).
- CI green.

## المرحلة 21 — legend/colours للطاولات المتأخرة (0.960.0)
- legend في كل الشاشات.
- thresholds per branch في UI.
- i18n.

## المرحلة 22 — offline replay hardening (0.961.0)
- idempotency tests for weak networks.
- conflict handling.
- sync client retries.

---

ملاحظة: بوابة الدفع (Mada/Stripe) مُؤجَّلة (قرار تجاري). لا merge/deploy.
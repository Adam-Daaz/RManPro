# خطة متابعة RMan POS — المراحل التالية (P21–P26)

الفرع: `beam` → `origin/beam`.  
الإصدار الحالي: `0.905.3`.  
القاعدة: خطة فقط. لا تنفيذ حتى موافقة المالك. كل مرحلة = كود + اختبارات + CI أخضر + commit/push + bump `backend/package.json` + تحديث `frontend/js/nav.js`.

## مبادئ
- مرحلة واحدة = commit + push + bump + changelog.
- تشغيل الاختبارات ذات الصلة قبل كل commit.
- لا تبدأ مرحلة جديدة قبل إغلاق السابقة.
- كل مرحلة مستقلة وقابلة للإلغاء.

## المراحل

### P21 — تحسين جدولة الموظفين + توقع تكلفة العمل ✅ (0.906.0)
- الهدف: خفض تكلفة العمل (أكبر تكلفة قابلة للتحكم).
- النطاق: جدولة تلقائية من توقعات الطلب (P10)، قيود توافر الموظفين، معاينة تكلفة العمل، تنبيه تجاوز الميزانية.
- الملفات: `backend/src/controllers/shifts*`, `backend/src/services/scheduling*`, `frontend/js/shifts.js`.
- اختبارات: scheduling + labor cost reports + RLS.
- إصدار مقترح: 0.906.0.

### P22 — انتهاء الصلاحية FEFO + لوحة الهدر ✅ (0.907.0)
- الهدف: تقليل هدر food (ثاني أكبر تكلفة).
- النطاق: `expiry_date` على `inventory_stock`/`lots`، FEFO при consumption، تنبيهات انتهاء صلاحية، لوحة هدر (قيمة + أسباب).
- الملفات: `database/migrations/`, `backend/src/services/inventory*`, `frontend/js/inventory*.js`.
- اختبارات: inventory expiry + FEFO + reports.
- إصدار مقترح: 0.907.0.

### P23 — SaaS onboarding + فوترة متعددة المستأجرين ✅ (0.908.0)
- الهدف: بيع RMan لعدة مطاعم (نمو المنصة).
- النطاق: self-serve signup، إعداد أولي (فرع/قائمة)، خطط/فوترة (Stripe أو محلي)، عزل المستأجرين (P0) مُفعل.
- الملفات: `backend/src/controllers/tenants*`, `backend/src/routes/platform*`, `frontend/*`.
- اختبارات: tenant isolation + onboarding E2E.
- إصدار مقترح: 0.908.0.
- ملاحظة: يتطلب قرار بوابة دفع (Mada/Stripe) — بحث gravity_index عند البدء.

### P24 — إمكانية الوصول (a11y) + أداء ✅ (0.909.0)
- الهدف: تقليل أخطاء الكاشير في الورديات الطويلة + سرعة PWA.
- النطاق: ARIA labels/roles، تباين، تنقل لوحة مفاتيح، lazy loading، code splitting، Lighthouse ≥ 90.
- الملفات: `frontend/*.html`, `frontend/js/*`, `frontend/css/*`.
- اختبارات: frontend-pages + a11y audit (axe) + Lighthouse CI.
- إصدار مقترح: 0.909.0.

### P25 — نسخ احتياطي آلي + استعادة (DR) ✅ (0.910.0)
- الهدف: حماية البيانات (P11 تصدير يدوي فقط).
- النطاق: نسخ احتياطي مجدول (DB + files)، اختبار استعادة في CI، تقرير RPO/RTO، تنبيه فشل.
- الملفات: `backend/scripts/backup*`, `.github/workflows/`, `docs/`.
- اختبارات: restore drill in CI.
- إصدار مقترح: 0.910.0.

### P26 — ترجمة Urdu ( localized )
- الهدف: تقليل سوء تفاهم في المطبخ (فريق Urdu).
- النطاق: إضافة locale `ur`، ترجمة مفاتيح i18n، RTL support، اختيار لغة per user.
- الملفات: `frontend/js/i18n.js`, `frontend/js/nav.js`, all `data-i18n`.
- اختبارات: i18n parity test (all keys present in ar/en/ur).
- إصدار مقترح: 0.911.0.

## ترتيب التنفيذ
P21 → P22 → P24 → P25 → P26 → P23

( P23 (SaaS) يُؤخر إلى النهاية لاعتماده على بوابة دفع وقرار تجاري. )

## ملاحظات
- ZATCA e-invoicing تبقى مستبعدة (قرار سابق).
- 1,2,3,4,6,11 من الاقتراحات (payment gateways, ZATCA, hardware, floor plan, kiosk ordering, audit reports) تُترك لخطة منفصلة (أولوية تجارية/امتثال).
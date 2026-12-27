# خطة تحسين الواجهة وتجربة الاستخدام — حالة التنفيذ

مرجع الخطة: `بريف_الـ_worker_تحسين_واجهة_وتجربة_RManPro.md`

| المرحلة | الحالة | ملاحظات |
|---|---|---|
| المرحلة أ — الأمان والـ lint | مكتملة | 0.860.1، CI أخضر |
| Phase 0 — خط الأساس | مكتملة | 0.861.0، 92 صورة + 3 رحلات (ui-shots/before) |
| Phase 1 — أساس التصميم والتنقل + وقفة موافقة | منفذة، بانتظار الموافقة | 0.862.0: قائمة جانبية مجمعة، drawer للموبايل، شاشة كاملة لـ POS/KDS، مكونات مشتركة في `app.css`، معاينة `ui-kit.html` |
| Phase 2 — الكاشير (POS) | منفذة | ترتيب 3 خطوات، بحث/فئات، سلة موبايل (0.863.0) |
| Phase 3 — المطبخ (KDS) | منفذة (تحسينات) | توحيد المكونات والتجاوب (0.863.0) |
| Phase 4 — لوحة التحكم (Dashboard) | منفذة (تحسينات) | توحيد tokens/components (0.864.0) |
| Phase 5 — Menu & Inventory | منفذة | body classes + shared tokens (0.865.0) |
| Phase 6 — Orders & Customers | منفذة | body classes + shared tokens (0.866.0) |
| Phase 7 — Operations | منفذة | body classes + shared tokens (0.867.0) |
| Phase 8 — Settings & Admin | منفذة | body classes + shared tokens (0.868.0) |
| المراحل التالية | مكتملة | جميع الصفحات تستخدم tokens مشتركة |

## Phase 1 — ما تم
- مجموعات القائمة: التشغيل، المنيو والمخزون، التقارير، العملاء والعروض، الإعدادات (مفاتيح i18n: `nav_group_*`).
- ديسكتوب ≥1024px: sidebar ثابت + `html.rman-has-sidebar`؛ موبايل: زر قائمة وdrawer مع خلفية وإغلاق بـ Esc.
- POS/KDS: `html.rman-fullscreen` + زر قائمة عائم، بدون شريط تنقل دائم.
- مكونات `app.css`: `.ui-tabs/.ui-tab`، `.ui-toolbar`، `.ui-search`، `.table-scroll`، `.ui-error-state`، `.ui-icon-btn`، وتصور الكاشير `.ui-pos-preview`.
- `frontend/ui-kit.html` + `frontend/js/ui-kit.js`: صفحة معاينة غير مربوطة في القائمة، مضافة إلى `ui-baseline.js` للتصوير.
- إصلاح workflow `ui-screenshots.yml`: `if-no-files-found: warn`.

## قرار مطلوب
الموافقة على شكل القائمة الجانبية والمكونات وتصور الكاشير قبل بدء Phase 2.

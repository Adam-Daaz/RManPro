# خطة الاستفادة من URY — بعد قراءة الكود

> المصدر: `github.com/ury-erp/ury` (استُنسخ وقرئ مباشرة، لا من صفحة التوثيق).
> الملفات المقروءة: `ury/ury/doctype/*` (43 doctype)، `ury/ury/api/ury_kot_generate.py`،
> `ury/api/ury_kot_display.py`، `ury/api/ury_waiter_print.py`، `ury/ury_pos/api.py`،
> `ury/api/self_ordering.py`، `ury/ury/doctype/ury_daily_p_and_l/ury_daily_p_and_l.py`،
> `pos/src/lib/menu-course-api.ts`، `self-order/src/*`.
> URY = Frappe/ERPNext. نأخذ **الفكرة**، لا الكود.

## 1) تصحيحات للمقارنة السابقة

| البند | ما قيل | ما في الكود فعلًا |
|---|---|---|
| وحدات إنتاج متعددة | صحيح | صحيح: `URY Production Unit` + جدول فرعي `URY Production Item Groups`. **التوجيه حسب Item Group**، ولكل وحدة عدة طابعات (`URY Printer Settings`) وفلتر نوع الطلب على KDS. الصنف خارج أي وحدة ← تحذير فقط، لا منع. |
| الكورسات وترتيب التقديم | موجودة | **تصنيف فقط**: `URY Menu Course`، وحقل `course` على صنف المنيو و`custom_course` على بند الفاتورة، و`serve_priority`/`indicate_course` على بند KOT. **لا كود يستخدم `serve_priority`** — لا إطلاق كورس تلقائي ولا ترتيب تقديم. العرض في سايدبار POS فقط. |
| تذاكر المطبخ كوثيقة مستقلة | غير واضح | موجودة: `URY KOT` بأنواع New / Order Modified / Cancelled / Partially cancelled / Duplicate. المهم: **عند التعديل لا تُطبع التذكرة كاملة**؛ `compare_two_array` يحسب الفرق ويُرسل الكميات المضافة فقط، وKOT إلغاء للكميات المسحوبة. يطابق قرارنا (بند بحالة، بلا جدول تذاكر). |
| حجز الطاولات | غير موجود عندنا | صحيح في URY: `URY Table Reservation` بحالات Requested/Confirmed/Completed/Cancelled/No Show، مرتبط بالفاتورة. لا تذكيرات ولا إشعارات. |
| طلبات الخدمة | غير موجود عندنا | صحيح: `URY Service Request` (Bill / Assistance) بحالات Open/Acknowledged/Resolved، **يمنع طلبًا مفتوحًا مكررًا** لنفس الطاولة/الفاتورة. |
| Checklists الافتتاح/الإغلاق | غير موجودة عندنا | صحيح: القالب `URY Checklist Item` على مستوى POS Profile (`applies_to` = Opening/Closing/Both، `is_mandatory`)، والسجل `URY POS Checklist Log` لكل يوم/وردية مع ملاحظات. **التحقق من الإلزامي في السيرفر** (`all_mandatory_checked`)، والواجهة تمنع الفتح/الإغلاق. |
| تكامل aggregators | غير موجود عندنا | **ليس تكاملًا في URY**: `aggregator_settings` جدول فرعي على الفرع (عميل + قائمة أسعار + طريقة دفع) + بادئة ترقيم + علم `is_aggregator`/`aggregator_id` على KOT. أي إدخال يدوي، بلا API. |
| P&L يومي | ميزانيات فقط عندنا | صحيح وقوي: `URY Daily P and L` يحسب COGS من وصفات BOM متداخلة وأسعار الشراء، مع فرق **قراءة عدّاد الكهرباء**، مواد مستهلكة، ومصروفات مباشرة/غير مباشرة. |
| عمولات الموظفين | غير موجودة عندنا | **غير موجودة في URY** أيضًا. `default_commission_rate` على العميل، و`grant_commission` علم أصناف ERPNext. لا شيء عن حوافز الموظفين. |
| Kiosk وأجهزة طاولة | QR فقط عندنا | صحيح: `URY Self Ordering Profile` (kiosk / QR table / QR pickup) + `URY Ordering Device` + `URY Ordering Session` (token_hash، expires_at) + تخطيطات Landscape/Portrait Kiosk. |
| تنبيهات تشغيلية للتأخير | متوسطة | **جزئي فقط**: `table_attention_time` يلوّن الطاولة المتأخرة، و`production_time` يُحسب عند "Served"، ولوحة تعرض متوسط زمن التذكرة. لا إشعار آلي (بريد/واتساب) ولا تنبيه لجمع الإلغاءات. |
| تقارير WhatsApp و AI | أثر LLM يحتاج فحص | **غير موجود**. تعليق صريح في `self_ordering.py`: لا تكامل مراسلة مثبّت؛ يوجد hook لبرنامج مستقبلي فقط. |

## 2) ما نستعيره (بالأولوية)

1. **تحقق السيرفر من الـ checklist الإلزامي** — لا نثق بالواجهة. فكرة URY: `all_mandatory_checked` في الدالة، وإن لم يكتمل تبقى الحالة `In Progress`.
2. **مقياس زمن التحضير لكل تذكرة** — URY يخزّن `production_time` عند الإغلاق ويعرض المتوسط. عندنا `warning_minutes` مضاف؛ الخطوة التالية قياس الزمن الفعلي لكل بند/وحدة.
3. **تلوين الطاولة المتأخرة** (`table_attention_time`) — رخيص ومفيد للكاشير، يُبنى على `created_at` للطلب المفتوح.
4. **KOT فروق فقط** — نطبّق نفس المنطق: عند تعديل الطلب نرسل الكميات المضافة، والإلغاء كإشعار منفصل. لا إعادة طباعة كاملة.
5. **إعادة الطباعة بمفتاح صلاحية** (`custom_enable_kot_reprint` + دور المدير في `confirm_cancel_kot`) — نأخذ الفكرة: إعادة الطباعة والإلغاء يحتاجان صلاحية، وتُسجَّل في audit.
6. **طلب خدمة بلا تكرار** — فهرس جزئي يمنع أكثر من طلب مفتوح لنفس الطاولة/الفاتورة.
7. **حجز الطاولات بالحالات الخمس** — بما فيها No Show، مع ربط الحجز بالفاتورة عند الجلوس.
8. **P&L من الوصفات الموجودة** — COGS من وصفاتنا وFIFO، وفرق عدّاد الكهرباء كمصروف مباشر.
9. **كورس كتصنيف فقط** — `course` + ترتيب عرض على `menu_items`، بلا إطلاق تلقائي (لأن URY نفسه لا يفعله).

## 3) ما لا نأخذه

- **Aggregators**: URY لا يملك تكاملًا، فلا شيء نستعيره. يبقى فجوة سوقية لنا (HungerStation، Jahez، Talabat).
- **Kiosk**: عندنا QR، والعائد قليل الآن.
- **عمولات الموظفين**: غير موجودة في URY أصلًا؛ تُبنى لاحقًا من بياناتنا لو احتجنا.
- **إعادة طباعة التذكرة كاملة بعد التعديل**: مرفوضة، والكود يؤكد نهج الفروق.

## 4) الخطة المحدثة

| المرحلة | المحتوى | جداول/ملفات |
|---|---|---|
| 1 ✅ | `warning_minutes` لكل وحدة + `Math.min` مع حد المطعم | `78_production_unit_warning_minutes.sql`، `production-units.js`، `ops-mail.js` |
| 2 ✅ | Checklist افتتاح/إغلاق مربوط بالوردية + تحقق إلزامي في السيرفر | `database/79_checklists.sql` (4 جداول: `checklists`, `checklist_items`, `checklist_runs`, `checklist_run_items`)، `backend/src/controllers/checklists.js`، `routes/checklists.js`، بوابة في `controllers/shifts.js` (فتح ينشئ التشغيل، إغلاق يرفض 409 `checklist_incomplete`)، واجهة في `settings-operations` و`shifts` |
| 3 ✅ | زمن التحضير وتلوين الطاولة المتأخرة | `database/80_prep_time.sql` (`order_items.prep_seconds` مع تعبئة القديم)، `orders.js` يكتبه عند `ready` ويمسحه عند `preparing`، `tables.js` يقرر `is_late` من أقدم فاتورة مفتوحة (حد الفرع `settings.table_attention_minutes` وإلا `alerts.overdue_minutes`)، وتلوين في `pos.js`/`pos.html` |
| 4 | الكورس وترتيب العرض | `menu_items.course` + `course_sort` + تصفية/سايدبار في `pos.html` و`kds.html` |
| 5 ✅ | P&L يومي | تقرير فقط: COGS من `recipes` + `inventory_lots`، مصروفات، فرق كهرباء. بلا جداول جديدة إلا `daily_expenses` إن لزم |
| 6 | حجز طاولات + طلبات خدمة | `table_reservations`، `service_requests` (بفهرس فريد جزئي للطلب المفتوح) + شاشة كاشير |

المرحلة 2 هي التالية. المرحلة 3 صغيرة ويمكن دمجها معها.

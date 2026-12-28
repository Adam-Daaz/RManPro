# خطة المتابعات (12 بند) — 0.937.0 → 0.949.0

هذه خطة فقط، ولم يبدأ أي تنفيذ.
الفرع: `beam` → `origin/beam`.
الإصدار الحالي: `0.937.0`.

## قواعد ثابتة لكل مرحلة

- مرحلة واحدة = commit واحد + push إلى `origin/beam` (بلا push قسري).
- كل مرحلة: كود + اختبارات + lint + bump `backend/package.json` + سجل تغيير (عربي + إنجليزي) في `frontend/js/nav.js`.
- ZATCA e-invoicing مستبعد.
- تحقق في الخادم، وليس في الواجهة فقط.
- إذا فشل اختبار: نصلح السبب، ولا نخفف الفحص.
- لا نبدأ مرحلة قبل إغلاق السابقة واخضرار الاختبارات.
- لا نشر (deploy) ولا دمج إلى `main` إلا في المرحلة 12 وبموافقة المالك.

## خريطة المقترحات (brainstorm → مرحلة)

| brainstorm # | المرحلة | الإصدار | الحالة الحالية |
|---|---|---|---|
| 1 | 1. تحميل تقارير ثقيلة عند الطلب (F8) | 0.938.0 | منفّذ جزئيًا (dashboard.js) |
| 2 | 2. قناة Telegram للتنبيهات | 0.939.0 | غير منفّذ (بريد فقط) |
| 3 | 3. طلب ذاتي kiosk/pickup | 0.940.0 | منفّذ جزئيًا (self-order QR) |
| 4 | 4. تحقق إلزامي للـ checklist في السيرفر | 0.941.0 | منفّذ جزئيًا (closing gate) |
| 5 | 5. KOT فروق فقط | 0.942.0 | منفّذ جزئيًا (production units) |
| 6 | 6. تلوين الطاولات المتأخرة | 0.943.0 | منفّذ جزئيًا (is_late + CSS) |
| 7 | 7. قياس وقت التحضير لكل تذكرة | 0.944.0 | منفّذ جزئيًا (prep_seconds) |
| 8 | 8. طلبات الخدمة (table calls) | 0.945.0 | منفّذ جزئيًا (backend + صفحة) |
| 9 | 9. تذكيرات الحجز / no-show | 0.946.0 | منفّذ جزئيًا (seating + sweep) |
| 10 | 10. SaaS onboarding (بدون بوابة دفع) | 0.947.0 | selfServeSignup موجود (env-gated) |
| 11 | 11. Backup restore drill في CI | 0.948.0 | drill مُؤتمت في CI |
| 12 | 12. دمج + نشر (clean-DB مُؤتمت) | 0.949.0 | fresh-install job موجود |

## ترتيب مقترح للتنفيذ

1 → 4 → 6 → 2 → 7 → 5 → 8 → 9 → 3 → 11 → 10 → 12

(البداية بـ 1 و 4 و 6 لأنها رخيصة وعالية القيمة اليومية، ثم 2، ثم البقية. 10 و 12 أخيرًا.)

---

## المرحلة 1 — تحميل تقارير ثقيلة عند الطلب (F8) (brainstorm #1) — 0.938.0

**الوضع الحالي:** `frontend/js/dashboard.js` يطبّق lazy-load لتقارير لوحة التحكم (IntersectionObserver + إعادة محاولة + إلغاء طلبات قديمة). صفحات المخزون والورديات والعملاء (وأي تقرير خارج لوحة التحكم) تجلب كل البيانات عند الفتح. لا lazy-load في صفحات أخرى.

**الهدف:** فتح كل صفحات التقارير أسرع على الشبكات الضعيفة.

**التنفيذ:**
- استخراج نمط lazy-load من dashboard.js إلى دالة مشتركة في `frontend/js/admin-common.js` (أو `report-sections.js`): مفتاح القسم، عنصر DOM، دالة تحميل.
- تطبيقه على صفحات التقارير: `reports.html`, `inventory.html`, `shifts.html`, `customers.html`, `suppliers` (إن وجد)، `budgets`.
- مؤشر تحميل وحالة خطأ مع زر إعادة محاولة لكل قسم.
- إلغاء الطلبات القديمة عند تغيير الفترة أو الفرع (AbortController).
- fallback: تحميل فوري إن لم يتوفر IntersectionObserver.

**الملفات:** `frontend/js/admin-common.js`, `frontend/js/dashboard.js`, صفحات التقارير, `frontend/css/app.css`, `frontend/js/i18n.js`.

**الاختبارات:** `backend/tests/lazy-reports.test.js` — فتح الصفحة يطلب القسم الأول فقط؛ فتح قسم يطلب endpoint الخاص به؛ تغيير الفترة يلغي القديم.

**المخاطر:** متوسطة (حالة التحميل). يعتمد على اختبارات Phase 4 (تغطية المتصفح).

**معيار النجاح:** عدد طلبات الفتح الأول أقل، وكل قسم يظهر عند الحاجة، بلا تمرير أفقي.

---

## المرحلة 2 — قناة Telegram للتنبيهات (brainstorm #2) — 0.939.0

**الوضع الحالي:** `backend/src/services/manager-alerts.js` يرسل بالبريد فقط. `alert_log` يحتفظ بـ `channel`، والتعليق يذكر Telegram لاحقًا. إعدادات `restaurants.settings.alerts` (switches, limits, cooldown) جاهزة.

**الهدف:** إضافة Telegram كقناة ثانية (اختيارية) إلى نظام التنبيهات (cooldown + log).

**التنفيذ:**
- إضافة إعداد `alerts.telegram_chat_id` و `alerts.telegram_bot_token` (أو bot token عام في env + chat_id per restaurant) في settings + schema.
- خدمة `backend/src/services/telegram.js` (sendMessage) تعيد `{ ok, reason }` مثل email.
- في `manager-alerts.js`: عند وجود chat_id، إرسال نفس المحتوى (نص) عبر Telegram (بالإضافة للبريد إن كان مفعّلًا). تسجيل كل قناة في `alert_log` (channel='telegram').
- صفحة `settings-operations` (أو settings): حقول chat_id + زر اختبار.
- cooldown مستقل لكل قناة (أو مشترك — قرار: مشترك لتفادي التكرار).

**الملفات:** `backend/src/services/telegram.js`, `manager-alerts.js`, `settings.js`, `schemas/alerts-settings.js`, `frontend/js/settings-operations.js`, `frontend/js/i18n.js`.

**الاختبارات:** اختبار unit لـ telegram.js (mock fetch)، اختبار sweep: مع chat_id يرسل Telegram؛ بدونه لا؛ cooldown يمنع التكرار.

**المخاطر:** متوسطة (بيانات اعتماد). لا نضع token في commit؛ env + settings.

**معيار النجاح:** تنبيه يصل عبر Telegram عندما يكون chat_id محددًا، ويُسجَّل في `alert_log`.

---

## المرحلة 3 — طلب ذاتي kiosk/pickup (brainstorm #3) — 0.940.0

**الوضع الحالي:** `frontend/self-order.html` + `self-order.js` يدعمان طلب QR للطاولة (dine-in) مع حالة الطلب. الخادم يدعم takeaway/dine_in (createPublicOrder، order_type). لا يوجد وضع kiosk/pickup في الواجهة ولا جلسة ضيف.

**الهدف:** توسيع الطلب الذاتي لوضع kiosk (pickup + dine-in) مع جلسة ضيف (بدون تسجيل دخول).

**التنفيذ:**
- (backend جاهز: createPublicOrder يدعم order_type dine_in/takeaway + branch_id + customer_name/phone.)
- إضافة `mode` query param في self-order.js: `table` (موجود) / `pickup` / `kiosk`.
- شاشة kiosk: قائمة أصناف + سلة + تأكيد + رقم طلب (بدون طاولة)، uses order_type=takeaway.
- جلسة ضيف: token قصير العمر (أو cookie) لربط طلبات نفس الجهاز (اختياري).
- إعداد في restaurant settings: `self_order_enabled`, `self_order_modes`.
- حماية: rate limit per IP/device (إن لم يكن موجودًا)؛ الخادم يحسب الأسعار (موجود).

**الملفات:** `frontend/self-order.html`, `frontend/js/self-order.js`, `backend/src/controllers/orders.js` (public path), `backend/src/routes/orders.js`, migrations (إن احتاج).

**الاختبارات:** اختبار API: إنشاء طلب pickup عام ينجح؛ dine-in يتطلب table_id (أو يُرفض)؛ rate limit.

**المخاطر:** متوسطة-عالية (auth للضيف). لا نثق بالأسعار من العميل.

**معيار النجاح:** ضيف يطلب من kiosk ويحصل على رقم طلب وتتبع حالة.

---

## المرحلة 4 — تحقق إلزامي للـ checklist في السيرفر (brainstorm #4) — 0.941.0

**الوضع الحالي:** `closingGate` exists in `checklists.js` and is enforced in `shifts.js` close (409 `checklist_incomplete`). `completeRun` and `mandatoryLeft` verify server-side. فتح الوردية ينشئ runs (opening + closing) لكن لا يتحقق من opening. الواجهة لا تعرض `missing_items`.

**الهدف:** إكمال التحقق في السيرفر: opening checklist gate (عند الحاجة) + tests + عرض خطأ clearly في الواجهة.

**التنفيذ:**
- إضافة `openingGate` (مماثل لـ closingGate) في checklists.js.
- تطبيقه حيث منطقي (مثلاً: لا يمكن تأكيد أول طلب / أو "جاهز للخدمة" قبل إكمال opening checklist). أو على الأقل: shift cannot move to "serving" state.
- الواجهة: عرض `missing_items` من 409 `checklist_incomplete` (رسالة + قائمة) بدل رسالة عامة.
- tests: رفض إغلاق/فتح مع mandatory unticked (server returns 409 + missing_items); passing when all ticked; template change after run doesn't block.

**الملفات:** `backend/src/controllers/checklists.js`, `shifts.js`, `frontend/js/shifts.js`, `frontend/js/i18n.js`.

**الاختبارات:** اختبارات API (closing + opening gate) + اختبار واجهة (عرض missing_items).

**المخاطر:** منخفضة. حساب/منطق يبقى في الخادم.

**معيار النجاح:** الخادم (وليس الواجهة) يمنع الإجراء عند checklist إلزامي ناقص، مع رسالة واضحة.

---

## المرحلة 5 — KOT فروق فقط (brainstorm #5) — 0.942.0

**الوضع الحالي:** `enqueueKitchenTickets` يرسل only new lines marked ADDITION عند إضافة items إلى طلب موجود (isAddition=true). Full reprint مرفوض مسبقًا. الإلغاء (cancelled) والخفض (qty reduction) لا يرسلان إشعارًا منفصلًا. KOT diff لتعديلات الطلب قد يرسل تذكرة كاملة في بعض المسارات.

**الهدف:** عند تعديل الطلب، إرسال الكميات المضافة فقط + إشعار منفصل للإلغاء/الخفض، بلا إعادة طباعة كاملة.

**التنفيذ:**
- في منطق print jobs (orders edit): compute diff (added lines, removed lines, qty changes).
- إنشاء print job type `kitchen_ticket` with payload containing only diff (added) marked ADDITION; separate job or flag for cancellations.
- صلاحية (manager) لإعادة طباعة كاملة (reprint_count + reprint_reason) — موجود.
- audit: log diff action.
- KDS: إظهار "ADDITION" badge (موجود لـ production units) — تعميم.

**الملفات:** `backend/src/controllers/orders.js`, `backend/src/controllers/print.js`, `frontend/js/kds.js`, `frontend/js/pos.js`.

**الاختبارات:** اختبار: تعديل طلب (إضافة صنف) ينشئ print job with only added lines; إلغاء صنف ينشئ إشعار منفصل; لا full reprint.

**المخاطر:** متوسطة (منطق diff). تقليل ضوضاء المطبخ.

**معيار النجاح:** المطبخ يرى فقط المضاف/الملغى، لا تذكرة كاملة عند التعديل.

---

## المرحلة 6 — تلوين الطاولات المتأخرة (brainstorm #6) — 0.943.0

**الوضع الحالي:** backend marks `is_late`, `open_minutes`, `attention_minutes`, `open_order_id`; POS shows late badge + CSS `.late`. KDS (`kds.js`) و `tables-qr.js` لا يلونان الطاولات المتأخرة.

**الهدف:** تلوين الطاولات المتأخرة في كل الشاشات (POS, KDS, tables page, dashboard) حسب `created_at` of open order, with consistent colors + legend.

**التنفيذ:**
- توحيد CSS class `table-late` / `is-late` across pages (pos, kds, tables, dashboard branch card).
- ألوان متدرجة (warning → danger) حسب open_minutes vs limit.
- إضافة legend (توضيح) في صفحة tables.
- إعداد limit per branch (موجود) — تأكيد ظهوره في UI.
- i18n keys ar/en/ur.

**الملفات:** `frontend/css/app.css`, `frontend/js/pos.js`, `frontend/js/kds.js`, `frontend/js/tables-qr.js` (إن وجد), `frontend/js/dashboard.js`, `frontend/js/i18n.js`.

**الاختبارات:** اختبار DOM (class present when is_late); `table-attention.test.js` already covers server.

**المخاطر:** منخفضة. بصري.

**معيار النجاح:** كل شاشة تعرض الطاولة المتأخرة بنفس اللون + badge minutes.

---

## المرحلة 7 — قياس وقت التحضير لكل تذكرة (brainstorm #7) — 0.944.0

**الوضع الحالي:** `order_items.prep_seconds` (ready_at - preparing_at) موجود; `prep-estimate.js` computes avg per menu item; `reports.js` has avg prep per item/station/order. KDS يعرض prep estimate per item (من prep-estimate)، لا وقت التحضير الفعلي للطلب. لا aggregate per ticket في KDS.

**الهدف:** قياس وقت التحضير لكل تذكرة (order-level) + report (avg per period/branch/item) + عرض في KDS.

**التنفيذ:**
- حساب `order.prep_seconds` = max/min/avg of line prep_seconds (أو وقت من أول preparing إلى آخر ready). قرار: max (ticket complete when last line ready).
- إضافة حقل محسوب (view or endpoint) `GET /api/reports/prep-time?from&to&branch`.
- KDS: إظهار وقت التحضير للطلب (إن وجد) + estimate من prep-estimate.
- dashboard: card avg prep time + trend.

**الملفات:** migration (view or column), `backend/src/controllers/orders.js` or reports, `frontend/js/kds.js`, `frontend/js/dashboard.js`, `frontend/js/i18n.js`.

**الاختبارات:** اختبار: line ready sets prep_seconds; order aggregate computed; report endpoint returns avg.

**المخاطر:** منخفضة-متوسطة. يعتمد على timestamps (preparing_at/ready_at).

**معيار النجاح:** KDS يعرض وقت التحضير للطلب؛ تقرير يعرض متوسط حسب فترة/فرع.

---

## المرحلة 8 — طلبات الخدمة (table calls) (brainstorm #8) — 0.945.0

**الوضع الحالي:** backend (`reservations.js`) + frontend `reservations.html/js` يدعمان service requests (waiter/bill/water/help) with dedup per table+kind. manager-alerts triggers on open > N min. لا trigger from guest (self-order.js has 0 references). لا إشعار KDS.

**الهدف:** تفعيل طلبات الخدمة من الضيف (QR self-order) + إشعار KDS/POS + dedup (موجود).

**التنفيذ:**
- self-order.js: أزرار "طلب نادل / الحساب / ماء / مساعدة" (visible when table mode) → POST /api/service-requests.
- KDS: إظهار service requests panel (open calls) with Done button (موجود في reservations page — تعميم أو embed).
- notification: sound/browser notification on new call (optional).
- dedup already via unique index; ensure guest cannot spam (rate limit).
- tests: guest creates call; duplicate returns existing; close sets status.

**الملفات:** `frontend/js/self-order.js`, `frontend/kds.html`, `frontend/js/kds.js`, `frontend/js/i18n.js`.

**الاختبارات:** اختبار API (create, dedup, close) already in reservations.test.js; add guest path test.

**المخاطر:** متوسطة (UX). لا تغيير DB.

**معيار النجاح:** ضيف يطلب نادلاً من QR؛ يظهر في KDS/POS؛ لا تكرار.

---

## المرحلة 9 — تذكيرات الحجز / no-show (brainstorm #9) — 0.946.0

**الوضع الحالي:** Atlas 6: seating + no-show sweep (markNoShows in reservations.js, scheduled in index.js). لا تذكيرات بريد. لا تقرير no-show.

**الهدف:** تذكيرات بريد قبل الحجز + تقرير no-show (عدد/نسبة) + إعدادات grace/reminder.

**التنفيذ:**
- cron/scheduler: إرسال بريد تذكير (X ساعات قبل) للمطعم/الضيف (إن وُجد بريد الضيف).
- no-show report endpoint + UI card (count, rate, by day/branch).
- إعدادات: `reservation_reminder_hours`, `reservation_grace_minutes` (موجود).
- reuse ops-mail.js.

**الملفات:** `backend/src/controllers/reservations.js`, `backend/src/services/ops-mail.js` (أو email), `frontend/js/reservations.js`, `frontend/js/i18n.js`.

**الاختبارات:** اختبار: reminder sent when within window; no duplicate; report counts correct.

**المخاطر:** منخفضة-متوسطة. لا بريد حقيقي في tests (mock).

**معيار النجاح:** تذكير يُرسل مرة؛ تقرير no-show يعرض الأرقام.

---

## المرحلة 10 — SaaS onboarding (بدون بوابة دفع) (brainstorm #10) — 0.947.0

**الوضع الحالي:** `POST /api/tenants` guarded by `TENANT_PROVISION_SECRET` (systemPool transaction). `POST /api/tenants/signup` (selfServeSignup) موجود (env-gated: SELF_SERVE_SIGNUP_ENABLED), creates restaurant + admin in transaction with advisory lock. لا email verification، لا defaults beyond restaurant+admin، لا onboarding wizard، لا frontend signup. payment gateway مُؤجَّل (قرار تجاري).

**الهدف:** إكمال self-serve onboarding (backend موجود): frontend signup page + email verification + onboarding wizard + defaults (branches/tables/settings) + تفعيل في production (env flag). بدون بوابة دفع. الفوترة/الاشتراك يدويًا (أو لاحقًا).

**ملاحظة (قرار المستخدم):** SaaS onboarding مقبول، لكن لا تضف payment gateway. لا تحصيل، لا Mada/Stripe. الاشتراك/الفوترة يدويًا (أو لاحقًا).

**التنفيذ:**
- reuse `selfServeSignup` (tenants.js) — أضف defaults (branch افتراضي، tables، settings currency/timezone).
- frontend `signup.html` + `signup.js` (public) → POST /api/tenants/signup.
- email verification (token) قبل تفعيل الدخول (أو auto-activate with phone OTP). migration: verification token + expires.
- onboarding wizard: إعدادات أساسية (اسم، عملة، ضريبة، فرع افتراضي).
- تفعيل في production: SELF_SERVE_SIGNUP_ENABLED=true (env).
- لا payment gateway، لا billing charges. (اشتراك/خطة = manual/placeholder.)
- feature flags per tenant (موجود) لتفعيل ميزات حسب الخطة (manual).

**الملفات:** `backend/src/controllers/tenants.js`, `backend/src/controllers/auth.js`, `frontend/signup.html`, `frontend/js/signup.js`, migrations (email verification token), `frontend/js/i18n.js`.

**الاختبارات:** اختبار: signup creates restaurant+admin; duplicate phone rejected; login works after verification; transaction rollback on failure.

**المخاطر:** عالية (auth/public). rate limit + validation + email verification.

**معيار النجاح:** مستخدم جديد يسجل ويحصل على مطعم + admin ويستطيع الدخول، بدون بوابة دفع.

---

## المرحلة 11 — Backup restore drill في CI (brainstorm #11) — 0.948.0

**الوضع الحالي:** CI has Restore drill step (pg_dump + restore-check.sh comparing row counts and money columns). `deployment/restore-check.sh` exists. متبقي: failure→GitHub issue (optional), tenant isolation check (no cross-tenant rows), monthly purge drill for archived tenants.

**الهدف:** تعزيز drill (موجود في CI): إضافة tenant isolation check (لا صفوف cross-tenant بعد restore) + failure→GitHub issue + monthly purge drill for archived tenants.

**التنفيذ:**
- تعزيز restore-check.sh / drill: tenant isolation check (assert no rows/markers from other tenants after restore).
- failure→GitHub issue (reuse existing pattern from plan-atlas).
- monthly purge drill (archived tenants): verify purge log + backup file + scratch restore.
- (drill already automated in CI — Restore drill step.)

**الملفات:** `backend/scripts/backup-restore-drill.js`, `.github/workflows/ci.yml`, `docs/BACKUP_RESTORE.md`.

**الاختبارات:** الوظيفة نفسها في CI (green).

**المخاطر:** منخفضة. لا تغيير كود إنتاج.

**معيار النجاح:** CI job خضراء على restore drill.

---

## المرحلة 12 — اختبار قاعدة نظيفة + دمج + نشر (brainstorm #12) — 0.949.0

**الوضع الحالي:** CI has fresh-install job (empty DB migrate → second migrate idempotency → server start → create-admin → sign in → empty checks). متبقي: دمج `beam` → `main` + نشر Coolify (بموافقة).

**الهدف:** دمج `beam` → `main` + نشر Coolify (بموافقة) + مراجعة نهائية. (اختبار قاعدة نظيفة مُؤتمت في CI بالفعل — fresh-install job.)

**التنفيذ:**
- مراجعة GitHub Actions: test + fresh-install + e2e + shift-blind + restore-drill خضراء.
- دمج `beam` → `main` (PR) بعد green (بموافقة).
- نشر Coolify: requires env keys (سؤال المستخدم). Deploy with existing process; no deploy without approval.
- (clean-DB test already automated — fresh-install job.)

**الملفات:** `.github/workflows/ci.yml`, `backend/scripts/create-admin.js` (إن احتاج), docs.

**الاختبارات:** CI job خضراء على قاعدة فارغة.

**المخاطر:** منخفضة (كود)؛ نشر يتطلب مفاتيح بيئة (سؤال المستخدم).

**معيار النجاح:** CI خضراء على قاعدة فارغة + دمج/نشر عند موافقة المالك.

---

## ما هو خارج هذه الخطة

- ZATCA e-invoicing.
- payment gateway (Mada/Stripe) — مؤجل per user decision.
- اختبار طابعة حقيقية أو بريد SMTP حقيقي.
- Full reprint of kitchen ticket (rejected earlier).
- WhatsApp reports.

## ملاحظة

هذه خطة فقط. لا تنفيذ حتى يبدأ المالك بالمرحلة المطلوبة. كل مرحلة = commit + push + bump version + changelog، per convention.
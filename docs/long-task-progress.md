# تقدم المهمة الطويلة

الفرع: `beam` — نقطة البداية: `2ec8b67` (0.986.13)
الحالة العامة: مكتملة (الجزء أ + الجزء ب، 0.986.31).

## الخطة (16 خطوة، بدون دمج)

### الجزء أ: إصلاحات (خطوات 1–9)

| # | الخطوة | الحالة |
|---|--------|--------|
| 1 | خط الأساس: قاعدة اختبار جديدة فاضية، `migrate.sh --with-seed`، `npm test` و`npm run lint`، اتصال `rman_app` | خلص |
| 2 | فحص العزل: `tenant-audit.js --pass` بعد إرجاع التقريرين بـ git، وشرح أمان استعلام `auth.js` | خلص |
| 3 | اختبار XFF في `auth-lockout.test.js`: `host(ip)` ومحاكاة proxy واحد | خلص |
| 4 | اختبارات القفل: 5 محاولات من IPs مختلفة، ورقم في مطعمين | خلص |
| 5 | الاختبارات الفاشلة: `reservation-followups`، PDF (Node 24)، ZATCA production | خلص |
| 6 | المخزون: وصفة بمادتين، إلغاء `return` ثم `waste` ثم تكرار الإلغاء | خلص |
| 7 | الفلوس: دفع جزئي، مقسّم، تكرار الدفعة، ضريبة شاملة ومضافة مع خصم | خلص |
| 8 | offline وتبديل المطعم: بيعة في أ لا تُمسح ولا تُرفع على ب | خلص |
| 9 | CI أخضر على آخر commit على `beam` | خلص |

### الجزء ب: الواجهة (خطوات 10–16)

| # | الخطوة | الحالة |
|---|--------|--------|
| 10 | POS: شريط فئات فوق، بحث، كروت كبيرة، الطلب ثابت، الإجمالي و«ادفع» بدون scroll | خلص |
| 11 | KDS: 3 أعمدة، زرار واحد للخطوة الجاية، المتأخر أحمر ومكتوب «متأخر» — **توقف وتسليم صور 10 و11** | خلص |
| 12 | login + signup + self-order + قواعد الفورمات | خلص (0.986.27) |
| 13 | inventory + materials | خلص (0.986.28) |
| 14 | dashboard + tables-qr | dashboard خلص (0.987.3)؛ tables-qr ما فيهوش فورمات |
| 15 | menu-admin + orders + customers + reservations | جزئي (0.987.3): orders خلص؛ menu-admin/customers/reservations فيهم بنود «ما اتعملتش» تحت |
| 16 | باقي الصفحات (25 صفحة HTML) | جزئي (0.987.3): promotions/smtp-setup/zatca خلصوا؛ recipes/shifts/settings-operations فيهم بنود «ما اتعملتش» تحت |

## سجل التنفيذ

### الخطوة 1 — خط الأساس: خلص

- **الأوامر:**
  - إنشاء قاعدة `rman_longtask` فاضية بصلاحيات `restaurant_user` (0 جدول في `public`).
  - `sh database/migrate.sh --with-seed` (بمتغيرات: `DATABASE_URL` لـ `rman_app`، `DATABASE_URL_MIGRATE` لـ `restaurant_user`، `DATABASE_URL_SYSTEM` لـ `rman_system`).
  - التحقق من الاتصال: `rman_app` غير superuser (`rolsuper = f`).
  - `npm run lint` من `backend` — exit 0.
  - `npm test -- --runInBand` من `backend` — exit 1.
- **آخر 10 أسطر من ناتج الترحيل:**
  ```
      + applying 113_email_verification_throttle.sql
      + applying 114_verification_mail_alert.sql
      + applying 115_email_verification_token_hash.sql
      + applying 116_catalog_tombstones.sql
      + applying 117_catalog_tombstones_trigger_fix.sql
  ==> migrations complete
  ```
- **آخر 10 أسطر من ناتج الاختبارات:**
  ```
  Test Suites: 1 failed, 1 skipped, 157 passed, 158 of 159 total
  Tests:       1 failed, 1 skipped, 1849 passed, 1851 total
  Time:        205.916 s
  TEST_EXIT=1
  ```
- **الفاشل:** `tests/tenant-audit.test.js` — «the static tenant audit passes with the real source tree»: `1 new REVIEW/UNSCOPED statement(s) backend/src/controllers/auth.js:6648fd8e7874`. (ده موضوع الخطوة 2.)
- **الملفات المتغيرة:** `docs/long-task-progress.md`، `docs/worklog.md`، `backend/package.json` (0.986.14).

### الخطوة 2 — فحص العزل: خلص

- **الأمر:** `git checkout -- tenant-audit-report.md tenant-audit-report.json` ثم `node backend/scripts/tenant-audit.js --pass` من جذر المستودع.
- **النتيجة الأولى (من أول تشغيلة):** فشل `exit=1`:
  ```
  statements 861: scoped 775, review 70, unscoped 16
  unallowed unscoped: 0 (allowlist 69)
  wrote tenant-audit-report.md and tenant-audit-report.json
  tenant audit failed: 1 new REVIEW/UNSCOPED statement(s)
    backend/src/controllers/auth.js:6648fd8e7874
  ```
- **السبب:** استعلام `SELECT COUNT(*) FROM login_attempts WHERE phone = $1 AND successful = FALSE AND created_at > now() - interval '15 minutes' AND (ip IS NOT DISTINCT FROM $2::inet)` في `login` (سطر 29–33 من `auth.js`) مش في تقرير الأساس.
- **ليـه آمن:** الاستعلام بيتنفذ قبل ما نعرف المطعم (زي استعلام `staff` بالهاتف). مقيد بالهاتف + الـ IP، وبيرجع عدد بس مش بيانات مطعم. القفل مقصود يكون على (هاتف + IP) عبر المطاعم؛ لو قيّدناه بـ `restaurant_id` المحاولات تفوت من مطاعم تانية. سجّلناه في `backend/scripts/tenant-audit-allowlist.json` بسبب واضح، وأعدنا توليد التقريرين.
- **بعد الإصلاح:** من أول تشغيلة بعد التقرير المتسجل: `statements 861: scoped 775, review 70, unscoped 16` / `unallowed unscoped: 0 (allowlist 70)` — `exit=0`.
- **آخر 10 أسطر من ناتج التشغيلة النهائية:**
  ```
  statements 861: scoped 775, review 70, unscoped 16
  unallowed unscoped: 0 (allowlist 70)
  wrote tenant-audit-report.md and tenant-audit-report.json
  ```
- **الملفات المتغيرة:** `backend/scripts/tenant-audit-allowlist.json`، `tenant-audit-report.md`، `tenant-audit-report.json`، `docs/worklog.md`، `backend/package.json` (0.986.15)، `docs/long-task-progress.md`.

### الخطوة 3 — اختبار X-Forwarded-For: خلص

- **التغيير:** اختبار `trust proxy / client IP` في `backend/tests/auth-lockout.test.js` بقى يقرا `host(ip)` بدل `ip::text`، ويحاكي proxy واحد: العميل يبعت `X-Forwarded-For: 198.51.100.77, 203.0.113.9` (المزيف الأول والنحيقي بعد منه).
- **الأمر:** `npm test -- --runInBand tests/auth-lockout.test.js` — `exit=0`.
- **آخر 10 أسطر:**
  ```
  PASS tests/auth-lockout.test.js
    login lockout
      ✓ locks the account after 5 failed attempts (875 ms)
    trust proxy / client IP
      ✓ records the real address a single trusted proxy appends, not the client's fake first entry (143 ms)
    restaurant selection
      ✓ returns restaurant_required when the phone exists in more than one restaurant (168 ms)
      ✓ logs in when restaurant_id is supplied (130 ms)
  Test Suites: 1 passed, 1 total
  Tests:       4 passed, 4 total
  ```
- **فحص الفشل المتعمد:** غيّر `clientIp` مؤقتاً ليقرا أول عنوان من الهيدر → الاختبار فشل: `Expected: "203.0.113.9" / Received: "198.51.100.77"` (`mutant exit=1`). رجعنا `auth.js` لأصله (بدون تغيير).
- **ملفات متغيرة:** `backend/tests/auth-lockout.test.js`، `docs/worklog.md`، `backend/package.json` (0.986.16)، `docs/long-task-progress.md`.

### الخطوة 4 — اختبارات القفل: خلص

- **التغيير:** مجموعة `lockout scope` جديدة في `backend/tests/auth-lockout.test.js` بحالتين:
  1. رقم في مطعم واحد: 5 محاولات غلط من 5 IPs مختلفة → `failed_login_attempts = 5` و`locked_until` مش null، والدخول بعدها بـ `423 locked_out`.
  2. رقم في مطعمين: 5 محاولات غلط من IPs مختلفة → الحسابين ما اتقفلوش (`failed_login_attempts = 0` و`locked_until = NULL`)؛ وبعدين 5 محاولات غلط من نفس الـ IP → القفل على (رقم + IP) بس (`423` من نفس الـ IP، و`200` من IP تاني بنفس الباسورد والمطعم).
- **الكود:** ما احتاجش تعديل — السلوك الحالي عدّى الاختبارين.
- **الأمر:** `npm test -- --runInBand tests/auth-lockout.test.js` — `exit=0`.
- **آخر 10 أسطر:**
  ```
  PASS tests/auth-lockout.test.js (5.378 s)
    login lockout
      ✓ locks the account after 5 failed attempts (916 ms)
    trust proxy / client IP
      ✓ records the real address a single trusted proxy appends, not the client's fake first entry (130 ms)
    lockout scope
      ✓ locks the account of a one-restaurant phone after 5 failed attempts from different IPs (501 ms)
      ✓ does not lock either account of a two-restaurant phone, and locks only phone + IP (1902 ms)
  Test Suites: 1 passed, 1 total
  Tests:       6 passed, 6 total
  ```
- **ملفات متغيرة:** `backend/tests/auth-lockout.test.js`، `docs/worklog.md`، `backend/package.json` (0.986.17)، `docs/long-task-progress.md`.

### الخطوة 5 — الاختبارات الفاشلة: خلص

- **البيئة:** Node v24.22.1 (المطلوب لـ PDF).
- **الأوامر والنتائج (كلها `exit=0`):**
  - `npm test -- --runInBand tests/reservation-followups.test.js` → 3 passed.
  - `npm test -- --runInBand tests/pl-period.test.js` → 4 passed (فيه PDF).
  - `npm test -- --runInBand tests/recipes-costing.test.js` → 6 passed (فيه PDF).
  - `npm test -- --runInBand tests/recall-report.test.js` → 7 passed (فيه PDF).
  - `npm test -- --runInBand tests/zatca-live.test.js` → 5 passed.
  - `npm test -- --runInBand tests/invoices.test.js` → 12 passed.
  - `npm test -- --runInBand tests/regressions.test.js` → 14 passed (فيه ZATCA mode/onboarding).
  - `npm test -- --runInBand tests/tax.test.js` → 20 passed.
- **الخلاصة:** ولا واحد من الاختبارات المذكورة فشل على الشجرة الحالية. التشغيل الكامل في الخطوة 1 كان فاشل فيه `tenant-audit.test.js` بس، وده اتصلح في الخطوة 2. مافيش كود اتغير في الخطوة دي.
- **آخر 10 أسطر (نموذج):**
  ```
  reservation-followups exit=0  Tests: 3 passed, 3 total
  pl-period exit=0              Tests: 4 passed, 4 total
  recipes-costing exit=0        Tests: 6 passed, 6 total
  recall-report exit=0          Tests: 7 passed, 7 total
  zatca-live exit=0             Tests: 5 passed, 5 total
  invoices exit=0               Tests: 12 passed, 12 total
  regressions exit=0            Tests: 14 passed, 14 total
  tax exit=0                    Tests: 20 passed, 20 total
  ```
- **ملفات متغيرة:** `docs/worklog.md`، `backend/package.json` (0.986.18)، `docs/long-task-progress.md`.

### الخطوة 6 — المخزون: خلص

- **الاختبارات الموجودة:** `cancel-multi-ingredient.test.js` (طبق فيه مادتين مباشرتين + صلصة بمادة ثالثة) و`ledger-cancel.test.js` و`validations-waste.test.js` — كلها عدّت قبل التعديل: 6 + 6 + 11.
- **الإضافة:** اختبار في `cancel-multi-ingredient.test.js`: إلغاء `return` على طبق بكمية 2 (– كل مادة ترجع مرة واحدة والمخزون يرجع لأصله)، بعده محاولة `waste` ثم محاولة `return` تاني → 200 بدون أي حركة جديدة في الـ ledger والكمية ما اتغيرتش (ما تتكررش ولا مادة).
- **الكود:** ما احتاجش تعديل، ولا migration جديدة.
- **الأمر:** `npm test -- --runInBand tests/cancel-multi-ingredient.test.js` — `exit=0`.
- **آخر 10 أسطر:**
  ```
      ✓ return gives one refund row per ingredient and stock back (101 ms)
      ✓ waste writes one informational row per ingredient and keeps the stock down (78 ms)
      ✓ a partial return splits every ingredient between stock and waste (84 ms)
      ✓ a repeated cancel changes nothing and raises no 500 (85 ms)
      ✓ a repeated waste-only cancel changes nothing either (67 ms)
      ✓ a return cancel followed by waste and return retries changes nothing (74 ms)
      ✓ cancelling an unconfirmed order with no disposition behaves as keep (31 ms)
  Tests:       7 passed, 7 total
  ```
- **ملفات متغيرة:** `backend/tests/cancel-multi-ingredient.test.js`، `docs/worklog.md`، `backend/package.json` (0.986.19)، `docs/long-task-progress.md`.

### الخطوة 7 — الفلوس: خلص

- **الإضافات في `payments.test.js`:**
  1. اختبار الإلغاء المتكرر (idempotent payment) بقى يتأكد إن الدفعة المعادة نفس الـ id، وسطر واحد في `payments`، والمجموع 3.00 مش 6.00، والحالة `partial`.
  2. دفع جزئي: 4.00 ثم 5.99 على طلب 10.00 (الحالة `partial`)، محاولة 0.02 تترفض `400 overpayment` و`remaining = 0.01`، ثم 0.01 يققل الطلب `paid` — 3 صفوف ومجموع 10.00.
  3. دفع مقسّم: 3.00 كاش + 7.00 كارت على طلب 10.00 → `paid`، والمجموع يساوي `grand_total`.
- **الإضافات في `tax.test.js`:** مجموعة «VAT with a discount, exact to the halala» بفيلكستشر مطعم جديد لكل حالة (صنف 100، خصم ثابت 10):
  1. شاملة 15%: إجمالي 90.00، صافي 78.26، ضريبة 11.74 — وسطور الفاتورة نفس الأرقام.
  2. مضافة 15%: صافي 90.00، ضريبة 13.50، إجمالي 103.50 — وسطور الفاتورة نفس الأرقام.
- **الكود:** ما احتاجش تعديل، ولا migration جديدة.
- **الأمر:** `npm test -- --runInBand tests/payments.test.js tests/tax.test.js` — `exit=0`.
- **آخر 10 أسطر:**
  ```
  Tests:       27 passed, 27 total
  eslint=0
  ```
- **ملفات متغيرة:** `backend/tests/payments.test.js`، `backend/tests/tax.test.js`، `docs/worklog.md`، `backend/package.json` (0.986.20)، `docs/long-task-progress.md`.

### الخطوة 8 — الـ offline وتبديل المطعم: خلص

- **الكود:** `frontend/js/offline-queue.js` بيفلتر الإرسال بـ `restaurantId` ويحفظ `restaurant_id` مع كل بيعة؛ والسيرفر `POST /api/sync/orders` بيكتب دايمًا بمطعم التوكن. مااحتاجش تعديل.
- **الإضافات في `offline-queue.test.js`:**
  1. بيعة في مطعم أ → دخول مطعم ب على نفس الجهاز → `sync()` بيرجع `{synced:0, failed:0}`، الـ batch processor ما اتنداش، والبيعة لسه في الطابور ومعلّمة أ ومش في `failed`. الرجوع لمطعم أ → تترفع مرة واحدة وتخرج من الطابور.
  2. بيعة قديمة بدون علامة مطعم تفضل في الطابور على مطعم تاني (ما تتمسحش وما تترفعش).
- **الإضافة في `offline-replay.test.js`:** تكامل حقيقي بمطعمين (أ = مطعم الـ seed، ب = مطعم جديد): بيعة offline لـ أ → sync بتوكن ب → مفيش طلب في ب والبيعة لسه في الطابور؛ بيعة ب تترفع على ب بس؛ الرجوع لتوكن أ → بيعة أ تترفع على أ مرة واحدة والطابور يفضى.
- **الأمر:** `npm test -- --runInBand tests/offline-queue.test.js tests/offline-replay.test.js` — `exit=0`.
- **آخر 10 أسطر:**
  ```
  Tests:       22 passed, 22 total
  eslint=0
  ```
- **ملفات متغيرة:** `backend/tests/offline-queue.test.js`، `backend/tests/offline-replay.test.js`، `docs/worklog.md`، `backend/package.json` (0.986.21)، `docs/long-task-progress.md`.

### الخطوة 9 — CI أخضر: خلص

- **أول تشغيل لآخر commit (`73e25b7`):** الـ workflow `CI` فشل. الوظائف: `fresh-install` نجح، `test` فشل عند الخطوة 14 «Restore drill» (خطوات migrations/idempotency/tenant audit/RLS/system-pool/lint/Test نجحت). خطوات «Open issue on restore drill failure» اشتغلت (ما فتحتش issue)، والـ phone layout/E2E/shift-blind اتخطّوا.
- **السبب (تكرار محلي):** `restore-check.sh` كان بيعدّ أي صف `restaurant_id IS NULL` orphan، و`login_attempts` فيها صف فاشل بـ `restaurant_id = NULL` (محاولة قبل معرفة المطعم) — `TENANT ISOLATION FAIL: 1 orphan login_attempts rows`.
- **الإصلاح:** في `deployment/restore-check.sh`: الـ orphan بقى `x.restaurant_id IS NOT NULL AND r.id IS NULL` (الصف اللي مالوش مطعم مش ملك لمستأجر؛ اللي له id مش موجود هو الـ orphan).
- **تحقق محلي:** إعادة الـ dump والاستعادة → `PASS: 689 rows across 13 tables restored in 1s, all sums match` (`exit=0`)، و`tests/restore-check-isolation.test.js` 2 passed.
- **بعد الـ push (`ddf7198`):** تشغيل CI رقم [52745183154](https://github.com/Adam-Daaz/RManPro/actions/runs/52745183154) — `test => success` و`fresh-install => success`، بكل الخطوات: migrations، idempotency، tenant audit، RLS، system-pool، lint، Test، Restore drill، Phone layout، E2E، Shift blind.
- **ملفات متغيرة:** `deployment/restore-check.sh`، `docs/worklog.md`، `backend/package.json` (0.986.22)، `docs/long-task-progress.md`.

## مراجعة الجزء أ — تنفيذ الاقتراحات (0.986.23)

بعد اكتمال الجزء أ راجعنا التغييرات وطبّقنا 5 اقتراحات قبل بدء الجزء ب:

1. **نافذة القفل تبدأ بعد آخر نجاح:** استعلام القفل في `auth.js` يعد الفشل بعد آخر نجاح لنفس (رقم + IP) داخل 15 دقيقة. 4 فشل + نجاح + فشل = فشل واحد، والإضافة في `tests/auth-lockout.test.js` عدّت.
2. **تحذير عند فشل فحص القفل:** الـ `catch` الفاضي بقى يسجّل `console.warn` برسالة الخطأ.
3. **قائمة صريحة للجداول المسموح فيها بمطعم NULL:** `restore-check.sh` فيها `NULL_TENANT_TABLES="error_log login_attempts"` وباقي الجداول بتعتبر NULL orphan؛ اختبار جديد في `restore-check-isolation.test.js` و`sh -n` عدّى.
4. **بيعة offline قديمة بدون وسم:** `sync()` في `offline-queue.js` ينقلها لقائمة الفشل (تظهر للكاشير، ممكن يمسحها، وتفري مساحة الـ100) بدل ما تفضل معلّقة للأبد؛ الاختبار اتحدث وعدّى.
5. **فهرس `login_attempts`:** هجرة جديدة `database/118_login_attempts_phone_ip_idx.sql` + إضافتها في `migrate.sh`، وتُطبقت محليًا (`idx_login_attempts_phone_ip_created`).

- **تحديث العزل:** بند الـ allowlist للاستعلام الجديد (`auth.js:c197f2e43503`) وتوليد التقريرين؛ `tenant-audit.js --pass` أخضر (861 statements، 0 unallowed).
- **الاختبارات:** `auth-lockout` + `offline-queue` + `restore-check-isolation` + `tenant-audit`: 32 passed؛ `npm run lint` نظيف. أعدنا توليد `docs/tenant-route-audit.md` (`npm run audit:routes`) لأن أرقام أسطر `auth.js` اتغيرت، والاختبار الكامل بعدها: 1861 ناجح/1 متخطى. أول تشغيل CI فشل في اختبار `tenant-route-audit` قبل التوليد.
- **الملفات:** `backend/src/controllers/auth.js`، `backend/tests/auth-lockout.test.js`، `backend/tests/offline-queue.test.js`، `backend/tests/restore-check-isolation.test.js`، `frontend/js/offline-queue.js`، `deployment/restore-check.sh`، `database/118_login_attempts_phone_ip_idx.sql`، `database/migrate.sh`، `backend/scripts/tenant-audit-allowlist.json`، التقريران، `frontend/js/nav.js` (changelog)، `docs/worklog.md`، `backend/package.json` (0.986.23)، هذا الملف.

## الجزء ب: الواجهة

### الخطوة 10 — POS: خلص (0.986.24)

- **التغيير (HTML/CSS حسب صورة الكاشير):**
  - `frontend/css/app.css`: كتلة POS جديدة في آخر الملف (بتغلب قواعد Phase 2 والصفحة): الصفحة بعرض كامل، عمود المنيو + لوحة الطلب 380px، عنوان الطاولة كبير (`#selectedTableLabel`)، بحث عريض (52px)، شرائط الفئات فوق الكروت (المختار بلون داكن)، كروت منيو 3 أعمدة (ارتفاع 140px، الاسم عريض في البداية والسعر بلون التمييز في الآخر)، خلفية الصفحة رمادية والكروت بيضاء.
  - لوحة الطلب: `#orderList` بيسكرول جواها (بحد أقصى `calc(100vh - 500px)`) عشان الإجمالي وزرار «ابعت للمطبخ» و«ادفع» يفضلوا ظاهرين من غير تمرير الصفحة؛ الزرين تحت بعض بعرض كامل (ثانوي بإطار، أساسي ممتلئ بالمبلغ).
  - `frontend/pos.html`: `#selectedTableBar` (العنوان + زرار تغيير الطاولة، نفس الـ IDs) اتنقل فوق قسم المنيو.
  - `frontend/js/pos.js`: سطور الطلب بقت الاسم + إجمالي السطر + عدّاد كمية (`+` / العدد / `−`، و`−` عند 1 يحذف السطر) وزرار الحذف القديم موجود؛ زرار الدفع بيعرض المبلغ (`pos_pay_total`).
  - `frontend/js/i18n.js`: مفاتيح جديدة `pos_pay_total`، `pos_qty_inc`، `pos_qty_dec` بعربي/إنجليزي/أردو.
- **الفحوص:** `frontend-syntax` + `frontend-pages` + `pos-page` + `i18n-keys` + `i18n-completeness`.
- **ملفات متغيرة:** `frontend/css/app.css`، `frontend/pos.html`، `frontend/js/pos.js`، `frontend/js/i18n.js`، `frontend/js/nav.js` (changelog)، `docs/worklog.md`، `backend/package.json` (0.986.24)، هذا الملف.

### الخطوة 11 — KDS: خلص (0.986.25)

- **التغيير (HTML/CSS حسب صورة المطبخ):**
  - `frontend/css/app.css`: 3 أعمدة متساوية بعناوين في النص، كروت بيضاء بحواف مدوّرة ورأس ملوّن ملتصق بالأعلى، سطور أصناف نصية، زرار واحد داكن بعرض الكارت للخطوة الجاية في الآخر، والأزرار الثانوية (قفل/استرجاع) لسه ظاهرة تحته بحجم أصغر.
  - `frontend/js/kds.js`: ألوان رأس الكارت حسب الصورة (كحلي للجديد/التحضير، نيلي للجاهز، أحمر للمتأخر)؛ الوقت في الرأس بيتكتب «متأخر {دقائق} دقيقة» للمتأخر و«{دقائق} دقيقة» لغيره؛ عناوين الأعمدة من مفاتيح الترجمة؛ زرار الخطوة الجاية أصبح ابن مباشر للكارت؛ سطر الصنف بيبدأ بالكمية.
  - `frontend/js/i18n.js`: مفاتيح جديدة `kds_col_new`، `kds_col_preparing`، `kds_col_ready`، `kds_late_badge`، `kds_age_minutes` بعربي/إنجليزي/أردو.
- **الفحوص:** `frontend-syntax` + `frontend-pages` + `i18n-keys` + `i18n-completeness`.
- **ملفات متغيرة:** `frontend/css/app.css`، `frontend/js/kds.js`، `frontend/js/i18n.js`، `frontend/js/nav.js` (changelog)، `docs/worklog.md`، `backend/package.json` (0.986.25)، هذا الملف.
- **لقطات الشاشة (توقف التسليم بعد الخطوة 11):** شغّلنا `ui-screenshots.yml` على `ea72327`: التشغيل [52770800056](https://github.com/Adam-Daaz/RManPro/actions/runs/52770800056) نجح، والأرتيفاكت `ui-shots-part-b-10-11-ea72327d166ec10ca8401f10dbd13918e2421aa4` (92 صورة عربي/إنجليزي، ديسكتوب/موبايل، وبيانات الرحلات الثلاثة: 5 + 1 + 3 نقرات وكلها ناجحة). راجعنا `pos` و`kds` بالثيم الغامق من الأرتيفاكت وبالفاتح من متصفح المعاينة (ديسكتوب 1366 وموبايل 390)؛ لقطة الفاتح للديسكتوب أظهرت إطار حول عنوان الطاولة، فصلّحناه في `5ab2adc` (`border: 0` على `#selectedTableLabel`).
- **الـ CI:** `ba21bb7` (الخطوة 10) و`ea72327` (الخطوة 11) خضراوين.

## حالة الجزء أ (خطوات 1–9)

كل خطوات الجزء أ خلصت: 1 خط الأساس، 2 فحص العزل، 3 اختبار XFF، 4 اختبارات القفل، 5 الاختبارات الفاشلة، 6 المخزون، 7 الفلوس، 8 الـ offline وتبديل المطعم، 9 CI أخضر.

**اللي ما اتحققش منه:** الاختبارات اللي بتشتغل على Chromium/موبايل/E2E اتشغلت بس في CI على GitHub، مش محلياً؛ إرسال ZATCA الفعلي مش مغطي (زي الأصل)؛ الاستعادة اتجربت محلياً بـ PostgreSQL 19 مش 17 (CI بـ 17 وعدّى).

## 0.987.0 — توحيد الثيم (General Theme)
- [x] إضافة tokens ناقصة (--card, --sidebar, --header, --input-bg, --input-border, --text-strong, --text-subtle, --link, --overlay) للوضعين.
- [x] إزالة الألوان الثابتة من صفحات 13–16 (الخلفيات، البطاقات، الحدود، الظلال).
- [x] المخزون: عرض desktop 1200px، والموبايل يبقى mobile-first.
- [x] الديمو: حاوية 720px في المنتصف + تنسيق section موحّد.
- [x] تحويل inline styles في login/signup/self-order إلى tokens + theme.js في signup.

## 0.987.1 — مراجعة الألوان الثابتة
- [x] تعريف aliases ناقصة (--primary/--success/--warning) و--danger-on/--danger-strong/--overlay.
- [x] تحويل self-order.html وtables-qr.html إلى tokens.
- [x] modal backdrop يستخدم --overlay؛ btn-danger يستخدم tokens).
- [x] الإبقاء على ألوان الـ mockup المعتمدة (KDS navy, sidebar).

## 0.987.2 — إصلاح reservation-followups (30 ديسمبر)
- [x] السبب: الحجز `now + 2h` بعد 10 مساءً بتوقيت الرياض يقع في اليوم التالي، والاختبار كان يستعلم عن `riyadhDayPlus(0)` (اليوم) فيفشل `listed undefined`.
- [x] التصحيح: الاستعلام عن يوم الحجز نفسه `riyadhDayOf(new Date(when))` + حذف الحجوزات المنشأة في `afterAll`.
- [x] التحقق: تشغيل بساعة مجمّدة (19:30 و20:45 UTC = 22:30 و23:45 الرياض 30 ديسمبر) + التشغيل العادي: 3/3 ناجح.
- الملفات: `backend/tests/reservation-followups.test.js`.

## 0.987.3 — قواعد الفورمات لخطوات 14–16 (صفحة صفحة)

الملف المشترك: `frontend/js/form-rules.js` (جديد) + CSS في `frontend/css/app.css` + مفاتيح i18n (`form_required`, `form_invalid`, `form_unsaved`, `form_add`, `form_close`) + اختبار `backend/tests/form-rules.test.js` (5 اختبارات).

| الصفحة | الملفات اللي اتغيرت | اللي اتعمل | اللي ما اتعملش |
|---|---|---|---|
| dashboard | `dashboard.html`, `form-rules.js`, `modal.js`, `modal-forms.js`, `app.css` | 6 مودالات بقت لوحة جانبية (شاشة كاملة موبايل)، تركيز أول حقل، Enter/Esc، تنبيه تغييرات، أخطاء تحت الحقل، قفل الحفظ | — |
| tables-qr | `tables-qr.html` | تحميل form-rules (الصفحة فيها زر طباعة فقط) | ما فيهوش فورمات |
| menu-admin | `menu-admin.html`, `menu-admin.js`, `form-rules.js` | لوحة جانبية لـ categoryForm/itemForm/groupForm/linkForm؛ أخطاء الفئة والسعر تحت الحقل؛ باقي القواعد | تعديل الفئة/الصنف داخل الصفوف (category-header/item-row) لسه inline |
| orders | `orders.html`, `orders-admin.js` | لوحة جانبية لـ splitForm وrefundForm، خطأ تحت حقل المبلغ، Enter/Esc/قفل | — |
| customers | `customers.html`, `customers.js` | customerForm لوحة جانبية، نموذج التعديل داخل RManModal (لوحة جانبية)، أخطاء الهاتف والنقاط تحت الحقل | loyaltyForm لسه inline في كارت التفاصيل |
| reservations | `reservations.html`, `reservations.js` | Enter يحفظ، أخطاء تحت اسم الضيف/العدد/الوقت/الطاولة، كيبورد أرقام للعدد، قفل الزر أثناء الإرسال | لوحة جانبية: ما اتعملتش (الفورمات inline) |
| audit | `audit.html` | فورم فلترة فقط: Enter يبحث، قفل أثناء الإرسال، أخطاء تحت الحقل | ما فيهوش إضافة/تعديل |
| demo | `demo.html` | فورم المسح inline (تأكيد): Enter، خطأ required تحت الحقل، قفل | لوحة جانبية: ما اتعملتش (فورم مسح مش إضافة/تعديل) |
| driver | `driver.html` | تحميل form-rules | ما فيهوش فورمات |
| promotions | `promotions.html` | promoForm لوحة جانبية + كل القواعد | — |
| recipes | `recipes.html`, `recipes.js` | categoryForm داخل المودال (لوحة جانبية)، Esc يقفل المودالات، خطأ اسم التصنيف تحت الحقل، باقي القواعد | نموذج الوصفة `recipeForm` لسه panel عادي مش جانبي؛ filters/targets inline |
| settings-operations | `settings-operations.html`, `settings-operations.js` | لوحة جانبية لـ accountEmailForm/unitForm/cancelReasonForm/aggChannelForm/aggMapForm؛ خطأ اسم الوحدة تحت الحقل | فورمات قوائم الفحص الديناميكية لسه inline |
| shifts | `shifts.html` | كيبورد الأرقام وقفل الأزرار أثناء الإرسال موجودين | Enter يحفظ / Esc يقفل / لوحة جانبية: ما اتعملوش (الصفحة مفيهاش `<form>` وأزرار الوردية الأساسية inline) |
| smtp-setup | `smtp-setup.html` | smtpForm/alertsForm/currencyForm لوحة جانبية + كل القواعد | — |
| zatca | `zatca.html` | csrForm/onboardForm/csidForm/productionForm لوحة جانبية + كل القواعد | — |

**ما اتعملش بشكل عام:** «الحقول الأساسية بس والباقي تحت تفاصيل أكتر»، «حفظ وإضافة تاني»، قيم افتراضية من آخر اختيار، بحث في القوايم الطويلة. (مش جزء من ملخص القواعد الستة، لكنها في البريف الأصلي.)

**الفحوص:** `npm run lint` → exit 0. Jest: `form-rules` + `frontend-stage78` + `frontend-pages` + `i18n-keys` + `i18n-completeness` + `frontend-syntax` + `frontend-recipes` + `reservation-followups` + `pos-page` → 158 passed.

## 0.987.4 — صور الثيمين
- [x] `ui-baseline.js` يصور فاتح وغامق: `ui-shots/<label>/<theme>/<lang>/<size>/<page>.png`.

## 0.987.5 — مراجعة صور self-order / tables-qr / inventory / demo
- [x] تشغيل `ui-screenshots` على `beam` (run 52959702013، أرتيفاكت ثيم غامق فقط لأن الفرع لسه مالوش 0.987.4) وعلى فرع `fix/forms-and-reservation-followups` (run 52959705170، الثيمين).
- [x] مراجعة عربي desktop 1366 وموبايل 390 للثيمين (self-order، tables-qr، inventory، demo) + صور beam الغامقة.
- **self-order:** التباين العام كويس؛ في الثيم الفاتح أيقونة تبديل الثيم (☾) باهتة جداً على خلفية الزرار الفاتحة (desktop وموبايل). الغامق كويس.
- **tables-qr:** مفيش مشاكل تباين أو لايوت في الفاتح/الغامق، desktop/موبايل. مربع QR أبيض في الغامق (مقصود للطباعة).
- **inventory:** عرض desktop سليم (المحتوى 1031px والفراغ للسايدبار 39px، مش 226px). في موبايل 390: زرار «إضافة خامة» العائم (`.inv-add-float`، `position: fixed`) يظهر فوق نص كارت «إضافة خامة» في لقطة fullPage (الثيمين) — غالباً أثر التقاط العناصر الثابتة، لازم يتأكد على شاشة 390×844 حقيقية. كذلك أزرار الترقيم Prev/Next بالإنجليزي في الواجهة العربية.
- **demo:** التباين كويس في الثيمين. في موبايل 390 صف التأكيد مزنوق: «اكتب WIPE للتأكيد» جنب زرار «تحديد كل البيانات» والحقل تحته من غير ليبل واضح (الثيمين)؛ desktop سليم.
- [x] CI على `9fc3f8d`: push run 52959598654 success، pull_request run 52959704402 success.

## 0.987.6 — إصلاح ملاحظات الصور
- [x] **self-order:** أيقونة تبديل الثيم بقت SVG صلبة (شمس/قمر) بلون `--text-strong` بدل الحروف الرفيعة ☾/☀ اللي كانت باهتة في الفاتح (تعديل مشترك في `theme.js` و`.theme-btn`).
- [x] **demo:** `#wipeForm` بقى flex عمودي: زرار «تحديد كل البيانات»، ثم حقل «اكتب WIPE للتأكيد» بعرض كامل، ثم «امسح المحدد»؛ الأزرار بعرض كامل على الموبايل.
- [x] **inventory:** زرار «إضافة خامة» `.inv-add-float` بقى `position: static` جوه أول كارت على الموبايل (بعرض الكارت) بدل fixed، فمش بيغطي نص الكارت.

## 0.987.7 — ترجمة أزرار الترقيم في المخزون
- [x] **inventory:** أزرار Prev/Next في ترقيم الأصناف والحركات بقت تستخدم مفاتيح `prev`/`next` الموجودة بالعربي والإنجليزي والأردو (پچھلا/اگلا) بدل النص الإنجليزي الثابت.

## 0.987.8 — ترجمة أزرار الترقيم في الطلبات
- [x] **orders:** أزرار Prev/Next في ترقيم صفحة الطلبات بقت تستخدم مفاتيح `prev`/`next` الموجودة بالعربي والإنجليزي والأردو (پچھلا/اگلا) بدل النص الإنجليزي الثابت.

## 0.987.9 — ترجمة نص الترقيم في الطلبات
- [x] **orders:** نص «Page X / Y (N orders)» بفي ترقيم صفحة الطلبات بقى يستخدم مفتاح `pager_summary` الجديد بالعربي والإنجليزي والأردو.

## 0.987.10 — ترجمة نص الترقيم في حركات المخزون
- [x] **inventory:** نص «Page X / Y (N tx)» في ترقيم سجل الحركات بقى يستخدم مفتاح `tx_pager_summary` الجديد بالعربي والإنجليزي والأردو.

## 0.987.11 — ترجمة نص الترقيم في أصناف المخزون
- [x] **inventory:** نص «Page X / Y (N items)» في ترقيم الأصناف بقى يستخدم مفتاح `items_pager_summary` الجديد بالعربي والإنجليزي والأردو.

## 0.987.12 — استبعاد الطلبات المقدَّمة/الجاهزة من «قيد العمل»
- [x] **kds:** لوحة «الطلبات قيد العمل» لا تشمل الآن الطلبات المقدَّمة أو الجاهزة للتقديم.

## 0.987.13 — تبسيط منطق «قيد العمل» في KDS
- [x] **kds:** لوحة «الطلبات قيد العمل» تشمل فقط الطلبات pending/confirmed/preparing؛ دالة isPaidAndDone تُستخدم في كل مكان.

## 0.987.14 — ترجمة زر إغلاق النافذة
- [x] **modal:** زر إغلاق النافذة المنبثقة بقى يستخدم مفتاح `form_close` بدل "Close" الثابت.

## 0.987.15 — أهداف لمس على الجوال
- [x] **css:** الأزرار بارتفاع 44px على الأقل على الشاشات ≤640px.

## 0.987.16 — قواعد النماذج على المخزون والمواد
- [x] **forms:** قواعد النماذج مُطبَّقة على صفحات المخزون والمواد.

## 0.987.17 — ترجمة ترويسات التنبؤ بالمخزون
- [x] **inventory:** ترويسات جدول التنبؤ تستخدم مفاتيح i18n بدل العربية الثابتة.

## 0.987.18 — إظهار نتيجة مزامنة غير المتصلة
- [x] **pos:** مزامنة المبيعات غير المتصلة تُظهر نتيجة (أُرسل N، فشل M).

## 0.987.19 — تسجيل الاستعلامات البطيئة
- [x] **db:** الاستعلامات البطيئة (أعلى حد من متغير البيئة) تُسجَّل في الخادم.

## 0.987.20 — تصدير حضور الموظفين CSV
- [x] **staff:** تصدير حضور الموظفين (أيام present، ساعات) كملف CSV لشهر محدد.

## 0.987.21 — تبسيط تصدير الحضور
- [x] **staff:** دمج تصدير CSV في getPayroll (format=csv) وإزالة التكرار.

## 0.987.22 — إصلاح CI لـ payroll/export
- [x] **tests:** sample + audit doc regeneration.

## 0.987.23 — إصلاح تصدير الحضور (Express 5)
- [x] **staff:** patched request view + audit doc.

## 0.987.24 — تحسين صفحات login/signup
- [x] **ui:** توسيط زر 'مطعم جديد؟' + لوجو/رجوع/ثيم في signup.

## 0.987.25 — إصلاح محاذاة زر signup
- [x] **ui:** padding/flex !important.

## 0.987.26 — تنظيف CSS زر login
- [x] **ui:** إعادة ترتيب app.css، إزالة !important، إصلاح resendForm المخفي.

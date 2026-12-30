# تقدم المهمة الطويلة

الفرع: `beam` — نقطة البداية: `2ec8b67` (0.986.13)
الحالة العامة: جاري التنفيذ — الجزء أ.

## الخطة (16 خطوة، بدون دمج)

### الجزء أ: إصلاحات (خطوات 1–9)

| # | الخطوة | الحالة |
|---|--------|--------|
| 1 | خط الأساس: قاعدة اختبار جديدة فاضية، `migrate.sh --with-seed`، `npm test` و`npm run lint`، اتصال `rman_app` | خلص |
| 2 | فحص العزل: `tenant-audit.js --pass` بعد إرجاع التقريرين بـ git، وشرح أمان استعلام `auth.js` | ما اتعملش |
| 3 | اختبار XFF في `auth-lockout.test.js`: `host(ip)` ومحاكاة proxy واحد | ما اتعملش |
| 4 | اختبارات القفل: 5 محاولات من IPs مختلفة، ورقم في مطعمين | ما اتعملش |
| 5 | الاختبارات الفاشلة: `reservation-followups`، PDF (Node 24)، ZATCA production | ما اتعملش |
| 6 | المخزون: وصفة بمادتين، إلغاء `return` ثم `waste` ثم تكرار الإلغاء | ما اتعملش |
| 7 | الفلوس: دفع جزئي، مقسّم، تكرار الدفعة، ضريبة شاملة ومضافة مع خصم | ما اتعملش |
| 8 | offline وتبديل المطعم: بيعة في أ لا تُمسح ولا تُرفع على ب | ما اتعملش |
| 9 | CI أخضر على آخر commit على `beam` | ما اتعملش |

### الجزء ب: الواجهة (خطوات 10–16)

| # | الخطوة | الحالة |
|---|--------|--------|
| 10 | POS: شريط فئات فوق، بحث، كروت كبيرة، الطلب ثابت، الإجمالي و«ادفع» بدون scroll | ما اتعملش |
| 11 | KDS: 3 أعمدة، زرار واحد للخطوة الجاية، المتأخر أحمر ومكتوب «متأخر» — **توقف وتسليم صور 10 و11** | ما اتعملش |
| 12 | login + signup + self-order + قواعد الفورمات | ما اتعملش |
| 13 | inventory + materials | ما اتعملش |
| 14 | dashboard + tables-qr | ما اتعملش |
| 15 | menu-admin + orders + customers + reservations | ما اتعملش |
| 16 | باقي الصفحات (25 صفحة HTML) | ما اتعملش |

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

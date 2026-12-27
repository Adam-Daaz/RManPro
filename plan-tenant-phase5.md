# خطة Phase 5 لمتابعات عزل المستأجرين (7 بنود في 6 مراحل)

اللغة: بسيطة. لا برمجة في هذا الملف، فقط خطوات.
القاعدة: بند واحد = commit واحد + push إلى GitHub `beam` + bump version + CHANGELOG (عربي+إنجليزي).
الاختبارات أولاً في كل بند.
الحالة: **المراحل 1–6 خلصت كلها (`0.853.0` → `0.854.0` → `0.855.0` → `0.856.0` → `0.857.0` → `0.858.0`).**
مراجعة نهائية بعد CI: `0.858.1` صلّح فحص الموبايل وتمرين الحذف، و`0.859.0` أكمل بند fanout.publish في المرحلة 4 وربط `--enable/--disable` بمشغل المنصة و429 لقفل الدخول.
قرار أمان لاحق (`0.860.0`): تعطيل الحذف النهائي (purge) والـ workflow بتاعه مؤقتًا لحد ما تتقرر سياسة الحذف، مع إبقاء dry-run.

الحالة الحالية: version `0.852.3`، آخر migration `105_tenant_api_key_lifecycle.sql`، أول رقم فاضي **106** (اتأكد قبل كل migration جديدة).
الترتيب المقترح: مرحلة 1 (أمان) → 2 (دقة الأدوات) → 3 (مقاييس) → 4 (WebSocket) → 5 (systemPool) → 6 (تمارين).

| المرحلة | البند | version مقترح | لماذا في مرحلة منفصلة |
|---|---|---|---|
| 1 — إغلاق صلاحيات المنصة | 1 | `0.853.0` | تغيير صلاحيات حساس، محتاج قرار المالك واختبارات 401/403 كثيرة |
| 2 — دقة الأدوات والاختبارات | 2–3 | `0.854.0` | تعديل مولد التقارير وإعداد CI، مستقل عن الكود |
| 3 — مقاييس وتنبيهات دائمة | 4 | `0.855.0` | migration جديدة + كتابة دورية على قاعدة البيانات |
| 4 — WebSocket متعدد السيرفرات | 5 | `0.856.0` | تغيير طريقة توصيل الرسائل، ومحتاج قرار التقنية |
| 5 — حوكمة `systemPool` | 6 | `0.857.0` | يعتمد على مسارات أُضيفت في المرحلتين 3 و4 |
| 6 — تمارين تشغيلية أقوى | 7 | `0.858.0` | workflows وتجارب على نسخ احتياطية، بدون تغيير واجهات |

> ملاحظة: أرقام الإصدارات مقترحة. لو اتدمج بندان في commit واحد، bump واحد يكفي.

---

## المرحلة 1 — إغلاق صلاحيات المنصة (البند 1)

### 1. نقل إجراءات المستأجر من السر المشترك إلى `platform_operator` + تقوية دخول المنصة
- **الهدف**: لا يوجد سر ثابت واحد يقدر ينشئ أو يؤرشف أو يسترجع أي مستأجر بدون سجل audit.
- **الملفات**:
  - `backend/src/routes/tenants.js`
  - `backend/src/controllers/tenants.js`
  - `backend/src/controllers/platform.js`
  - `backend/src/middleware/platform-auth.js`
  - `backend/src/scripts/create-platform-operator.js` (لو محتاج تحسين)
  - migration جديدة لو احتجنا جدول محاولات دخول للمنصة: `database/106_platform_login_attempts.sql` (أو إعادة استخدام `login_attempts` لو فيها `restaurant_id` nullable — اتأكد أولاً)
  - tests: `backend/tests/platform-operator.test.js`، `tenant-onboarding.test.js`، `tenant-archive.test.js`
  - `docs/<تحديث وثيقة المنصة>` و`docs/PROJECT_GUIDE.md` قسم tenancy
- **الخطوات**:
  1. (**معتمد**) إلغاء `TENANT_PROVISION_SECRET` فوراً: توكن `platform_operator` فقط، والسر يتشال من `.env.example` وdeployment والكود.
  2. `POST /api/tenants` و`POST /api/tenants/:id/archive` و`POST /api/tenants/:id/restore` تبقى محمية بـ `authenticatePlatformOperator`.
  3. كل إجراء يكتب صف في `audit_log` (مين، أي مستأجر، العملية، التفاصيل) عبر `recordAudit`.
  4. قفل محاولات دخول المنصة بعد عدد فشل (مثلاً 10 محاولات/15 دقيقة لكل هاتف) مع رسالة 429.
  5. (**معتمد**) MFA إلزامي لمشغلي المنصة: إعادة استخدام نفس نمط MFA الموجود للموظفين، بجدول منفصل `platform_mfa_devices`، وأي مشغل غير مفعّل عليه MFA لا يقدر يعمل login.
  6. تحديث `create-platform-operator.js` عشان ينشئ/يفعّل/يوقف مشغل، وتوثيق خطوات إنشاء أول مشغل.
  7. Tests:
     - مدير مطعم عادي ياخد 403 على provision/archive/restore.
     - مشغل منصة نشط ينجح، والصف مكتوب في `audit_log`.
     - مشغل موقوف ياخد 401.
     - سر قديم في الهيدر ما بقاش يعمل (يرجّع 401).
     - قفل المحاولات يرجّع 429.
     - MFA: توكن بدون تحقق ياخد 403.
  8. تحديث docs/tenant-lifecycle.md (مين يوافق ومين ينفذ) و`.env.example`.
- **الخطر**: قفل الدعم لو مفيش مشغل منصة جاهز. الحماية: خطوة إنشاء أول مشغل موثقة + اختبار على قاعدة تجريبية.
- **التحقق**: 401/403 للحالات غير المصرح بها، audit موجود لكل عملية، CI أخضر، والـ full suite على DB جديدة.

---

## المرحلة 2 — دقة الأدوات والاختبارات (البندان 2–3)

### 2. تصحيح وثيقة مراجعة المسارات
- **الهدف**: `docs/tenant-route-audit.md` تعكس الحقيقة: المسارات المحمية بـ middleware أو handlers inline تظهر صح، مش "public" أو "handler not found".
- **الملفات**: `backend/scripts/tenant-routes.js`، `docs/tenant-route-audit.md`، test جديد `backend/tests/tenant-route-audit.test.js` (أو إضافة للاختبار الموجود).
- **الخطوات**:
  1. المولد يفهم:
     - middleware المستخدمة على مستوى الراوتر (`router.use(...)`) وأنواع الحراسة: `authenticateToken` / `authenticatePlatformOperator` / `authenticateMetrics` / سر provisioning.
     - الـ handlers المكتوبة inline (مثل `routes/tenants.js` و`routes/internal.js`) وتاني الـ middleware في نفس السطر.
     - مصدر المستأجر: توكن، باراميتر، سر، أو بدون.
  2. عمود Auth يوضح: token / platform_operator / metrics_secret / provision_secret / public.
  3. Test يتأكد إن:
     - مفيش "(handler not found)" لمسارات المنصة والمستأجرين والمقاييس.
     - `/api/internal/metrics` يظهر محمي (secret أو platform_operator) مش "any signed-in".
     - `/api/tenants` وarchive/restore يظهروا حسب الحالة بعد المرحلة 1.
  4. إعادة توليد الوثيقة وتشغيلها في CI (اختبار يفشل لو الوثيقة قديمة: يقارن الناتج بالملف الملتزم).
  5. تحديث `docs/tenant-surfaces.md` لو اتغير شيء.
- **الخطر**: المولد نصّي وهش. الحماية: اختبار ثابت على الملفات الحالية، وأي route جديد غريب يظهر "(inline)" بدل ما يختفي.
- **التحقق**: `npm run audit:routes` + test المراجعة أخضر، والمخرجات تطابق الملف في Git.

### 3. حل جذري لمشكلة التاريخ والمنطقة الزمنية في الاختبارات
- **الهدف**: لا يقع CI أحمر بعد 21:00 UTC بسبب فرق يوم UTC/الرياض.
- **الملفات**: `.github/workflows/ci.yml`، `backend/tests/setup-env.js` (أو `global-setup.js`)، helper جديد `backend/tests/helpers/riyadh-day.js`، أي test لسه بيستخدم `CURRENT_DATE` أو `new Date()` محلي.
- **الخطوات**:
  1. في CI: `TZ=Asia/Riyadh` لـ Node، وضبط timezone جلسة قاعدة الاختبار لـ `Asia/Riyadh` (مثلاً `options=-c timezone=Asia/Riyadh` في URL قاعدة الاختبار، أو `PGTZ=Asia/Riyadh`).
  2. helper واحد يحسب "يوم الرياض" ويستخدم في الاختبارات.
  3. مسح الاختبارات: أي test فيه `CURRENT_DATE` أو مقارنة تاريخ بدون timezone يتحول للـ helper أو لتاريخ صريح.
  4. Test/فحص ثابت (grep gate) يمنع `new Date().toISOString().slice(0,10)` أو `CURRENT_DATE` الجديدة في الاختبارات إلا في allowlist مع سبب.
  5. تشغيل الـ full suite محليًا مرة على الأقل مع `TZ=UTC` ومرة مع `TZ=Asia/Riyadh` (لو الوقت يسمح) للتأكد.
- **الخطر**: تغيير TZ يغيّر توقعات بعض الاختبارات. الحماية: تشغيل الـ suite كامل بعد التغيير على DB جديدة.
- **التحقق**: CI أخضر، والـ suite يعدّي في أي وقت من اليوم، والفحص الثابت شغال.

---

## المرحلة 3 — مقاييس وتنبيهات دائمة (البند 4)

### 4. تخزين المقاييس في قاعدة البيانات والتنبيهات الفعلية
- **الهدف**: أرقام كل مستأجر لا تضيع مع restart، وتتجمع من كل السيرفرات، والتنبيه يوصل فعلاً بدل ما يكون مجرد علم في JSON.
- **القرارات المعتمدة**:
  - مدة الاحتفاظ بالمقاييس: **30 يوم** (`METRICS_RETENTION_DAYS` افتراضي 30).
  - التنبيه يروح لـ **إيميل صاحب المطعم + platform ops** (رسالة للمشغلين على بريد منصة موثق في الإعدادات، مع cooldown في `alert_log`)، و`/api/internal/metrics` يفضل يحمل قائمة alerts للـ scraping.
- **الملفات**:
  - migration جديدة `database/106_tenant_metrics_windows.sql` (الرقم يتأكد وقت التنفيذ): جدول `tenant_metrics_windows` فيه `restaurant_id`، `window_start`، `requests`، `errors_5xx`، `rate_limited`، وhistogram buckets للمدة (بدل تخزين عينات خام)، مفتاح فريد `(restaurant_id, window_start)`، RLS مفعّل ومفروض وسياسة tenant.
  - `backend/src/lib/tenant-metrics.js` (تجميع في الذاكرة + histogram + snapshot)
  - `backend/src/middleware/tenant-metrics.js` (بدون تغيير في الشكل)
  - مسار flush دوري: `backend/src/services/metrics-flusher.js` جديد (كل `METRICS_FLUSH_INTERVAL_MS`، افتراضي 10 ثواني) يكتب upsert لكل مستأجر عبر `runWithTenant`، والتنظيف القديم يندمج مع sweep الـ error-log الموجود بدل مسار `systemPool` جديد.
  - `backend/src/routes/internal.js` (endpoint يقرأ النافذة من DB + الذاكرة؛ نفس شكل الرد قدر الإمكان)
  - `backend/src/lib/tenant-metrics.js` thresholds + توليد alert عبر `recordAudit`/`alert_log` أو خدمة التنبيهات الموجودة.
  - `backend/tests/tenant-metrics.test.js` + test جديد لـ flush/restart/instanceين.
  - `backend/package.json` (سكريبت لو محتاج)، `.env.example`، docs.
- **الخطوات**:
  1. كتابة migrations + تسجيلها في `migrate.sh` + التأكد إن `audit:rls` يعدي.
  2. histogram ثابت الحدود (مثلاً 16 bucket من 5ms لـ 10s) لحساب p95 تقريبي من الدمج.
  3. flusher: يجمع كل النوافذ ويعمل upsert بالجمع (atomic increments)، ويتجاهل الفشل مع log (fail open زي rate limiter).
  4. عند الإقلاع: يحمّل آخر نافذة/نافذتين من DB عشان `/api/internal/metrics` يفضل مستمر بعد restart.
  5. حساب التنبيهات من أرقام النافذة الحالية + السابقة (مش من الذاكرة فقط)، مع cooldown في `alert_log` لمنع الإرسال المتكرر.
  6. endpoint `/api/internal/metrics`: نفس الحراسة (secret أو platform_operator)، ويدعم `?window=5m` (افتراضي مناسب) ويرجع `since` و`generated_at`.
  7. Tests:
     - flush يكتب الصفوف صح.
     - "restart": تصفير الذاكرة ثم snapshot يرجّع نفس الإجمالي من DB.
     - "instanceين": مجموع العدّادات صح.
     - عزل مستأجر: `rman_app` بدون سياق يرى صفوف صفر، ومستأجر B مش شايف A.
     - الشرح: 429 و5xx يزيدوا العدّادات، والـ p95 محسوب صح من histogram.
     - التنبيه يتسجل مرة واحدة في نافذة الـ cooldown.
     - التنظيف يحذف النوافذ الأقدم من مدة الاحتفاظ.
  8. تحديث docs (المقاييس، المتغيرات، خطوات التشغيل).
- **الخطر**: كتابة على DB كل 10 ثواني لكل مستأجر. الحماية: upsert دفعي، window موحّد، ومقاييس لمستأجر واحد بس لما يكون عنده طلبات.
- **التحقق**: كل الاختبارات الجديدة + القديمة خضراء، والـ RLS gate أخضر، والـ full suite على DB جديدة، وقياس بسيط للتأثير على الطلبات.

---

## المرحلة 4 — WebSocket متعدد السيرفرات (البند 5)

### 5. توصيل رسائل WebSocket بين السيرفرات
- **الهدف**: لما يكون فيه أكتر من نسخة من السيرفر: حدث لمستأجر يوصل لكل الجلسات، والأرشفة تقفل الجلسات على كل النسخ.
- **القرار المعتمد**: PostgreSQL `LISTEN/NOTIFY` (مفيش مكتبة أو خدمة جديدة).
- **الملفات**:
  - `backend/src/ws/server.js` (فصل التوصيل المحلي عن النقل)
  - `backend/src/ws/fanout.js` جديد: واجهة `publish(room, event)` / `closeTenant(tenantId)` + تنفيذ `local`
  - `backend/src/ws/pg-notify.js` جديد لو اتختار Postgres: قناة واحدة `rman_ws_fanout`، رسالة JSON فيها نوع الحدث والغرفة والحمولة.
  - `backend/src/controllers/tenants.js` و`services/tenant-status.js` (إغلاق الجلسات يبعت أمر إغلاق لكل النسخ)
  - `backend/src/config.js`، `.env.example`، `docs/tenant-surfaces.md`، `deployment/` (لو محتاج متغير جديد)
  - tests: `ws-auth.test.js`، `ws-tenant-isolation.test.js`، `ws-tenant-archive.test.js` + test تعدد نسخ.
- **الخطوات**:
  1. نقل الرسائل الحالية على واجهة `fanout.publish("restaurant:<id>", payload)`.
  2. `WS_FANOUT=local` (افتراضي، للتطوير والاختبار المفرد) أو `WS_FANOUT=pg`.
  3. في وضع `pg`:
     - اتصال `pg` مخصص للاستماع (Client واحد، مش من pool الطلبات) مع إعادة اتصال تلقائية.
     - `publish` يعمل `pg_notify` ويوزع محليًا كذلك.
     - عند استقبال إشعار: يوزع فقط على الجلسات المحلية في نفس الغرفة، ويتجاهل أي غرفة مش `restaurant:<uuid>`.
     - أمر `close_tenant` يقفل جلسات المستأجر على كل النسخ (الكود 4403).
     - حد حجم رسالة Postgres (حوالي 8000 بايت): لو الحمولة أكبر، log وتحذير (معظم الأحداث الحالية صغيرة — يتأكد أثناء التنفيذ).
  4. تسجيل اتصال الاستماع ضمن جرد `systemPool`/جرد اتصالات قاعدة البيانات (يتسجل في المرحلة 5).
  5. تحديث docs: التشغيل بنسخة واحدة وبنُسخ متعددة، والمتغيرات المطلوبة.
  6. Tests:
     - نسختا WebSocket (أو transport وهمي) على نفس القناة: رسالة من نسخة توصل لجلسة على النسخة التانية ولغة واحدة.
     - مستأجر B مش بيستقبل رسالة A (نفس اختبارات العزل الحالية).
     - الأرشفة على نسخة تقفل جلسة مستأجر على النسخة التانية بكود 4403.
     - وضع `local` يفضل شغال زي القديم.
     - لو القناة فشلت، الرسائل المحلية تفضل شغالة مع log.
- **الخطر**: فقدان رسالة لو الاتصال انقطع. الحماية: إعادة اتصال + تسجيل log؛ ولو محتاج ضمان أقوى في المستقبل، Redis/Streams يبقى بند منفصل.
- **التحقق**: الاختبارات الجديدة والقديمة خضراء، وتشغيل محلي بنسختين يثبت التوصيل، والـ full suite على DB جديدة.

---

## المرحلة 5 — حوكمة `systemPool` (البند 6)

### 6. جرد آلي لحد S1 وتقليل/ضبط المسارات
- **الهدف**: مفيش مسار cross-tenant جديد يعدي بدون مراجعة، والحد 12 يبقى واضح ومُدار.
- **القرار المعتمد**: الحد يفضل **12** للـ "مسارات" المعتمدة. اتصال استماع WebSocket يتوثق كـ "اتصال بنية تحتية" وليس مسار tenant، فلا يزيد العدد.
- **الملفات**:
  - `backend/scripts/system-pool-audit.js` جديد + `backend/package.json` (`audit:system-pool`) + `.github/workflows/ci.yml`
  - `backend/scripts/system-pool-allowlist.json` جديد: كل مسار مسموح مع سبب
  - `backend/src/db/system-pool.js` (تحديث التعليق والـ allowlist)
  - `docs/PROJECT_GUIDE.md` قسم tenancy
  - test جديد `backend/tests/system-pool-audit.test.js`
- **الخطوات**:
  1. السكريبت يقرأ `backend/src` ويلاقي كل ملف/دالة بتستخدم `systemPool` أو `pg_notify` client، ويطابقها مع الـ allowlist.
  2. الـ allowlist فيها الإثنا عشر الحاليين + أي إضافة من المرحلة 4 (استماع WebSocket) مع سبب مكتوب.
  3. أي استخدام جديد مش في القائمة يفشل السكريبت والـ test. أي مسار في القائمة مش مستخدم يتشال.
  4. مراجعة الإضافات الجديدة من المرحلتين 3 و4:
     - metrics flusher: يستخدم `runWithTenant`، والتنظيف مدموج مع sweep موجود → صفر مسار جديد.
     - WebSocket listener: لو اتصال `pg` مستقل مش استعلام عبر `systemPool`، يتسجل كـ "اتصال بنية تحتية" وليس مسار tenant — القرار موثق في الخطة.
  5. لو العدد زاد عن 12 بعد المراجعة، لازم دمج sweepات لتقليل العدد. اتصال استماع WebSocket يتوثق منفصل في `docs/PROJECT_GUIDE.md` كاتصال بنية تحتية (Client للـ LISTEN فقط، مش استعلام عبر `systemPool`).
  6. خطوة CI قبل lint/test + تحديث الوثيقة.
- **الخطر**: الدمج بين sweepات ممكن يكسر سلوك قديم. الحماية: اختبارات الـ schedulers (`scheduler-tenant-context.test.js`) تعدي قبل وبعد.
- **التحقق**: `npm run audit:system-pool -- --pass` يعدي، واختبار الحقن يفشل مع مسار وهمي، والوثيقة مطابقة.

---

## المرحلة 6 — تمارين تشغيلية أقوى (البند 7)

### 7. تمرين نسخ/استعادة بعزل مثبت + تنبيه فشل + تمرين purge + فحص الموبايل إلزامي
- **الهدف**: نتأكد إن الاستعادة بترجع بيانات مستأجر واحد بدون أي صفوف مستأجر تاني، وإن فشل التمرين يوصل لحد، وإن الحذف النهائي مجرب، وإن فحص الموبايل يمنع الانحدار.
- **القرارات المعتمدة**:
  - تنبيه فشل التمرين: **GitHub issue** تلقائي بـ `GITHUB_TOKEN` (صلاحية `issues: write` في الـ workflow).
  - فحص الموبايل: **إلزامي** (شيل `continue-on-error: true`).
- **الملفات**:
  - `backend/scripts/tenant-backup-drill.js`
  - `backend/tests/tenant-backup-drill.test.js`
  - `.github/workflows/tenant-drill.yml`
  - workflow جديد `.github/workflows/tenant-purge-drill.yml` (أو خطوة في نفس الملف)
  - `backend/tests/tenant-deletion-drill.test.js`
  - `.github/workflows/ci.yml` (فحص الموبايل)
  - `deployment/RESTORE.md`، `docs/tenant-lifecycle.md`
- **الخطوات**:
  1. **عزل النسخ**: التمرين يعمل على مستأجرين في نفس قاعدة الاختبار (A وB)، يأخذ نسخة A، ويتأكد إن النسخة مفيهاش أي id أو marker خاص بـ B. بعد الاستعادة في قاعدة scratch: أعداد الصفوف الأولية نفسها لـ A، وB غير موجودة.
  2. **تنبيه الفشل**: خطوة `if: failure()` تكتب ملخص واضح + تفتح GitHub issue تلقائي (مع منع التكرار لو فيه issue مفتوح لنفس المشكلة)، وتظبط صلاحيات الـ workflow (`issues: write`).
  3. **تمرين الحذف**: مستأجر مؤرشف أقدم من مدة الاحتفاظ، dry-run أولاً، ثم `--execute --approved-by "Drill"`، والتأكد من: ملف نسخة احتياطية موجود، صف في `tenant_purge_log`، صفر صفوف متبقية للمستأجر، والنسخة تقدر تترجع. يشتغل مجدول شهريًا ويدويًا.
  4. **فحص الموبايل**:
     - التأكد إنه مستقر (نتائج آخر التشغيلات).
     - لو فيه سبب flake معروف: إصلاحه.
     - شيل `continue-on-error: true` فورًا، وخليه gate زي باقي الخطوات.
  5. تحديث `deployment/RESTORE.md`: خطوات الاستعادة، وكيف تقرأ نتيجة التمرين، ومين يتصرف لو فشل.
  6. Tests:
     - تمرين النسخ يفشل لو ظهر صف من B في النسخة (اختبار سلبي).
     - تمرين الحذف يرفض بدون موافقة/قبل المدة، وينجح بعدها (موجود — يتوسع لو محتاج).
     - سكريبت التمرين يخرج JSON فيه حقول العزل الجديدة.
  7. تشغيل يدوي للـ workflow من GitHub Actions للتأكد من النجاح.
- **الخطر**: وقت CI أطول شوية بسبب تشغيل إضافي. الحماية: التمرين الأسبوعي على schedule منفصل، وفحص الموبايل زي ما هو.
- **التحقق**: تشغيل يدوي ناجح للـ workflows، والـ CI أخضر، وتقرير التمرين يوضح العزل بوضوح.

---

## القرارات المعتمدة من المالك

1. **البند 1**: إلغاء `TENANT_PROVISION_SECRET` فورًا، وMFA إلزامي لمشغلي المنصة.
2. **البند 4**: احتفاظ المقاييس 30 يوم، والتنبيه لإيميل صاحب المطعم وplatform ops.
3. **البند 5**: PostgreSQL `LISTEN/NOTIFY`.
4. **البند 6**: حد `systemPool` يفضل 12، واتصال استماع WebSocket موثق كاتصال بنية تحتية.
5. **البند 7**: تنبيه فشل التمرين عبر GitHub issue، وفحص الموبايل إلزامي.

## ملاحظات

- ممنوع إضافة مكتبة جديدة إلا بقرار من المالك وبعد إثبات إن مفيش بديل.
- بعد كل بند: lint + `audit:tenant` + `audit:rls` + `audit:routes` + `audit:system-pool` (بعد المرحلة 5) + tests المستهدفة ثم الـ full suite على قاعدة بيانات جديدة.
- الـ CI لازم يفضل أخضر، والـ migrations تفضل idempotent (تشغيل `migrate.sh` مرتين ينجح).
- كل بند يحدّث CHANGELOG (عربي+إنجليزي) في `frontend/js/nav.js` و`backend/package.json` + `package-lock.json`.
- الخطة معتمدة وجاهزة للتنفيذ. بداية التنفيذ تحتاج طلب صريح من المالك.

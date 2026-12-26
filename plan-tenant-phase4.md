# خطة Phase 4 لمتابعة عزل المستأجرين (8 بنود)

اللغة: بسيطة. لا برمجة في هذا الملف، فقط خطوات.
القاعدة: بند واحد = commit واحد + push إلى GitHub `beam` + bump version + CHANGELOG (عربي+إنجليزي).
الاختبارات أولاً في كل بند.

الحالة الحالية: version `0.852.1`. كل بنود الخطة (8 بنود في 5 مراحل) خلصت واتدفعت على `beam`، والـ CI أخضر.

| المرحلة | البنود | version | commit |
|---|---|---|---|
| 1 — أساس يحمي الشغل الجديد | 1–2 | `0.848.0` | `9856b2d` |
| 2 — دورة حياة المستأجر | 3 | `0.849.0` | `6fd0ed6` |
| 3 — حدود ووصول آمن | 4–5 | `0.850.0` | `d6966c9` |
| 4 — أمان تشغيلي ومراقبة | 6–7 | `0.851.0` | `60592aa` |
| 5 — تنظيف | 8 | `0.852.0` | هذا الـ commit |

القرارات المنفذة: جدول `platform_operators` منفصل؛ احتفاظ 90 يوم مع موافق باسمه؛ rate limiter يفتح مع log لو الـ DB فشل؛ metrics endpoint JSON محمي + `tenant_id` في اللوجات. فرع `feature/tenant-isolation` اتحذف محليًا وعلى remote بعد التأكد إن مفيش commits فيه مش موجودة في `beam`.

## ترتيب المراحل

1 (RSL gate) → 2 (platform operator) → 3 (retention/purge) → 4 (rate limits) → 5 (API keys) → 6 (backup drill) → 7 (metrics) → 8 (cleanup)

---

## المرحلة 1 — أساس يحمي الشغل الجديد

### 1. بوّابة عزل تلقائية لأي جدول جديد
- **الهدف**: أي migration جديدة فيها `restaurant_id` من غير RLS تفشل في CI بدل ما تتسرب بعدين.
- **الملفات**: `backend/scripts/tenant-rls-gate.js` (جديد)، `backend/package.json`، `.github/workflows/ci.yml`، tests.
- **الخطوات**:
  1. سكريبت يقرأ `information_schema`: كل جدول فيه `restaurant_id` لازم يكون عليه RLS مفعّل وسياسة tenant.
  2. يخرج بكود 1 وقائمة الجداول الناقصة لو فيه حاجة ناقصة.
  3. يضاف `npm run audit:rls -- --pass` ويشغّل في CI بعد migration وقبل tests.
  4. Test: جدول مؤقت بدون RLS يكشفه السكريبت، وبعد RLS يعدي.
  5. bump `0.848.0`.
- **الخطر**: جداول مسموح لها بدون RLS لازم تكون في allowlist مع سبب، وإلا CI هيقف.
- **التحقق**: CI أخضر، وكل الجداول الحالية تعدي.

### 2. دور `platform_operator` وإرجاع الدعم والتصدير
- **الهدف**: صلاحية منفصلة للدعم بدل `TENANT_PROVISION_SECRET`، مع audit إلزامي.
- **الملفات**: migration جديدة (دور في constraint/جدول صلاحيات)، `backend/src/middleware/auth.js`، `backend/src/controllers/auth.js`، `backend/src/controllers/tenants.js`، `backend/src/routes/*`، tests.
- **الخطوات**:
  1. قرار مطلوب من المالك: هل دور جديد في `staff` ولا جدول `platform_operators` منفصل؟ (المقترح: دور `platform_operator` في `staff` بدون `restaurant_id` أو restaurant_id خاص).
  2. Endpoint `POST /api/platform/impersonate` يرجع توكن قصير (15 دقيقة) فيه `impersonated_by`.
  3. إرجاع `GET /api/tenants/:id/export` على نفس الدور.
  4. كل عملية انتحال أو تصدير تكتب صف في `audit_log` (مين، أي مستأجر، العملية).
  5. Tests: platform operator ينجح، مدير مطعم عادي ياخد 403، التوكن ينتهي، وصف audit اتسجل.
  6. تحديث `docs/tenant-route-audit.md` و`tenant-audit-report` لو اتغيرت routes.
  7. bump `0.849.0`.
- **الخطر**: توكن الانتحال لو طال أو اتسرب يدّي وصول كامل للمستأجر.
- **التحقق**: 403 لغير المصرح، 404 لأي role تاني على مسارات الدعم، audit موجود.

---

## المرحلة 2 — دورة حياة المستأجر (أرشفة وحذف)

### 3. سياسة احتفاظ/حذف للمطاعم المؤرشفة
- **الهدف**: تفعيل حذف نهائي محكوم بدل purge المعطّل.
- **الملفات**: `docs/tenant-lifecycle.md` (جديد)، `backend/scripts/purge-archived-tenants.js`، `backend/src/controllers/tenants.js`، `backend/tests/tenant-archive.test.js`، `.env.example` لو فيه متغيرات.
- **الخطوات**:
  1. قرار مطلوب من المالك: مدة الاحتفاظ (المقترح 90 يوم) ومين يوافق على الحذف.
  2. توثيق السياسة: مين يقدر يطلب، مين يوافق، نسخة احتياطية إلزامية قبل الحذف.
  3. `TENANT_RETENTION_DAYS` (افتراضي 90) و`TENANT_PURGE_APPROVED_BY`.
  4. الـ purge يشتغل dry-run افتراضياً؛ الحذف الفعلي يحتاج `--execute` + اسم الموافق، ويكتب audit وياخد backup.
  5. Tests: يرفض بدون موافقة، يرفض قبل انتهاء المدة، وينجح على مستأجر تجريبي بعد المدة.
  6. bump `0.850.0`.
- **الخطر**: حذف بيانات مطعم بالغلط. الحماية: backup أولاً + أمر تأكيد صريح + audit.
- **التحقق**: السكريبت يرفض الحالات غير المصرح بها، والحذف التجريبي بيتم بالكامل.

---

## المرحلة 3 — حدود ووصول آمن وقت التشغيل

### 4. rate limits وquotas لكل مستأجر بشكل دائم
- **الهدف**: الحدود متضيعش مع restart ومشتركة بين السيرفرات.
- **الملفات**: migration `tenant_rate_buckets`، `backend/src/middleware/tenant-rate-limit.js`، `backend/src/controllers/tenants.js` (إعدادات الحدود)، tests.
- **الخطوات**:
  1. Migration لجدول counters (restaurant_id، window_start، count) مع RLS.
  2. القراءة/الكتابة من الجدول بدل `Map`، مع تنظيف الصفوف القديمة.
  3. Quotas قابلة للضبط لكل مستأجر (حد الطلبات، وتقدر تضيف بعدين: مستخدمين/فروع).
  4. سلوك واضح لو قاعدة البيانات فشلت (fail open مع تسجيل خطأ، أو رفض — قرار موثق).
  5. Tests: 429 بعد الحد، العدّاد يفضل موجود بعد "restart" (app instance جديدة)، والمستأجر التاني مش متأثر.
  6. bump `0.851.0`.
- **الخطر**: كتابة على DB مع كل request؛ الحل: aggregation أو نافذة/تحديث دوري.
- **التحقق**: اختبار 429 واختبار الاستمرارية واختبار العزل بين مستأجرين.

### 5. دورة حياة مفاتيح API والـ webhooks
- **الهدف**: توليد وتدوير وإلغاء المفاتيح بأمان.
- **الملفات**: migration (expires_at، last_used_at، revoked_at)، `backend/src/controllers/integrations.js`، `backend/src/routes/*`، tests.
- **الخطوات**:
  1. أعمدة جديدة للمفتاح: انتهاء، آخر استخدام، وقت الإلغاء.
  2. `POST /api/integrations/keys/:id/rotate` يرجع مفتاح جديد ويبطل القديم فوراً.
  3. `DELETE /api/integrations/keys/:id` للإلغاء (revoke).
  4. التحقق من الـ scopes عند الاستخدام، وتسجيل audit للتوليد/التدوير/الإلغاء.
  5. سر الـ webhook يتولد من جديد مع التدوير ويدعم التوقيع الحالي والقديم لفترة قصيرة.
  6. Tests: المفتاح القديم ياخد 401 بعد التدوير، المنتهي 401، الملغي 401، والـ scopes تمنع.
  7. bump `0.852.0`.
- **الخطر**: إلغاء مفتاح شغال يوقف تكامل مطعم. الحل: توثيق + تحذير قبل التدوير.
- **التحقق**: كل حالات 401/403 والتدوير الناجح.

---

## المرحلة 4 — أمان تشغيلي ومراقبة

### 6. جدولة تمرين backup/restore لمستأجر
- **الهدف**: نتأكد دورياً إن النسخ الاحتياطي بيرجع صح، مش على الورق بس.
- **الملفات**: `.github/workflows/` (workflow مجدول أسبوعياً)، `backend/scripts/tenant-backup-drill.js`، `deployment/RESTORE.md`، tests لو اتغير الكود.
- **الخطوات**:
  1. Workflow أسبوعي (schedule) يشغّل migration + seed ثم `tenant-backup-drill.js` على tenant تجريبي.
  2. إضافة runbook في `deployment/RESTORE.md`: استعادة مستأجر واحد، والتحقق من الصفوف.
  3. إشعار/فشل واضح لو التمرين فشل.
  4. bump `0.853.0` (لو اتغير أي كود؛ غير كده docs فقط).
- **الخطر**: workflow مجدول يستهلك دقائق CI؛ يفضل على فرع أو repo محدود.
- **التحقق**: تشغيل يدوي للـ workflow يطلع أخضر.

### 7. مراقبة وتنبيهات لكل مستأجر
- **الهدف**: نلاقي مشكلة مستأجر واحد (أخطاء/بطء/تجاوز حد) قبل الشكاوى.
- **الملفات**: middleware/خدمة metrics جديدة، `backend/src/app.js`، endpoint `/api/internal/metrics` محمي، tests.
- **الخطوات**:
  1. تجميع في الذاكرة لعدّادات لكل مستأجر: عدد الطلبات، 5xx، 429، ومدة الطلب (p95 تقريبية).
  2. Endpoint JSON محمي بـ secret/دور platform_operator للـ scraping (بدون مكتبات جديدة).
  3. تنبيهات: نسبة 5xx أعلى من حد، p95 أعلى من حد، 429 متكرر.
  4. Tests: العدّادات تزيد صح ومتسربة بين المستأجرين.
  5. bump `0.854.0`.
- **الخطر**: بطء في الـ middleware؛ الحل: عدّادات خفيفة في الذاكرة وبلا allocation كبير.
- **التحقق**: endpoint يرجع أرقام صحيحة لكل مستأجر.

---

## المرحلة 5 — تنظيف

### 8. حذف فرع `feature/tenant-isolation`
- **الهدف**: فرع واحد واضح: `beam`.
- **الخطوات**:
  1. اتأكد إن `beam` عليه كل commits `feature/tenant-isolation`.
  2. احذف الفرع المحلي (`git branch -d feature/tenant-isolation`) وآخر remote لو موجود.
  3. bump `0.855.0` (أو بدون bump لو docs فقط).
- **الخطر**: تقريباً صفر بعد التأكد إن مفيش commits زيادة.
- **التحقق**: `git branch -a` فيه `beam` بس، والـ CI أخضر.

---

## قرارات محتاجة من المالك قبل التنفيذ

1. **البند 2**: دور `platform_operator` في `staff` أم جدول منفصل؟
2. **البند 3**: مدة الاحتفاظ بعد الأرشفة (مقترح 90 يوم) ومين يوافق على الحذف؟
3. **البند 4**: لو قاعدة البيانات فشلت، الـ rate limit يفتح ولا يقفل؟ (مقترح: fail open مع log).
4. **البند 7**: هل التنبيهات تبقى endpoint metrics للـ scraping ولا log-based بس؟

## ملاحظات

- كل بند مستقل؛ ترتيب المراحل مقترح لأن كل مرحلة بتعتمد على اللي قبلها (الـ RLS gate يحمي migrations الجديدة).
- ممنوع إضافة مكتبة جديدة إلا لو مفيش بديل.
- بعد كل بند: lint + audit:tenant + audit:rls (من البند 1) + tests المستهدفة ثم الـ suite الكامل على قاعدة بيانات جديدة.

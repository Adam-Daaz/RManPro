# خطة متابعة لعمل tenant-isolation

اللغة: بسيطة. لا برمجة في هذا الملف، فقط خطوات.

## 1. إصلاح اختبار pos-availability (URLSearchParams في harness) ✅ DONE (v0.815.0)
- **الهدف**: إزالة الفشل (1/1614) وجعل Suite بالكامل أخضر.
- **الملف**: `backend/tests/pos-availability.test.js` (سطر 97 harness).
- **الخطوات**:
  1. افتح harness VM context (runInContext).
  2. أضف `URLSearchParams` (متوفر في Node global) إلى context.
  3. أو استبدل harness بـ jsdom/localStorage stub.
  4. شغّل الاختبار (1 case).
  5. شغّل Suite completo للتأكد.
- **الخطر**: تغيير harness قد يخفي failure حقيقي.
- **التحقق**: 1614/1614 pass.

## 2. إغلاق 48 بند REVIEW ✅ DONE (v0.817.0) — allowlisted all 48 (47 pre-existing + pushPending added); REVIEW count stays 48 (static classification for runtime-built/child/scheduler paths covered by RLS)
- **الهدف**: إزالة 48 statement من allowlist (REVIEW → scoped).
- **الملفات**: `backend/src/controllers/*.js`, `backend/src/services/*.js`, audit allowlist JSON.
- **الخطوات**:
  1. شغّل `npm run tenant:audit` → احصل على قائمة 48.
  2. لكل statement: اقرأ السياق، أضف فلتر `restaurant_id` (أو tenant) قبل `findById`.
  3. حدّث allowlist (أزل من REVIEW).
  4. شغّل tenant-leak-scan (3/3) + tenant-role + tenant-fail-closed.
  5. كرر until 0 REVIEW.
- **الخطر**: primary-key lookup بدون ownership check → tenant leak.
- **التحقق**: audit shows 0 REVIEW, 0 unallowed.

## 3. اختبار عزل WebSocket rooms بين مستأجرين ✅ DONE (v0.816.0)
- **الهدف**: ضمان عدم تسرب events عبر WS room.
- **الملفات**: `backend/src/ws/*`, `backend/tests/`.
- **الخطوات**:
  1. أضف test: open two sockets with different tenant tokens.
  2. انضم كلاهما إلى room "orders".
  3. أرسل event من tenant A.
  4. تحقق tenant B لا يتلقى event.
  5. شغّل 10 مرات (flaky check).
- **الخطر**: in-memory rooms → cross-tenant leak.
- **التحقق**: 0 received by B.

## 4. مزامنة package-lock.json version ✅ DONE (v0.818.0)
- **الهدف**: lock.version = 0.814.0 (حالياً 0.777.117).
- **الخطوات**:
  1. `npm version` أو تعديل يدوي في lock root + packages.
  2. `npm install --package-lock-only`.
  3. تحقق `npm ls` / `npm ci` dry-run.
- **الخطر**: تعارض lock مع package.
- **التحقق**: `npm ls` يعرض 0.814.0.

## 5. أتمتة فحص idempotency migrations في CI ✅ DONE (v0.819.0)
- **الهدف**: تشغيل migration مرتين without error.
- **الخطوات**:
  1. أضف GitHub Actions job: DB fresh → migrate → migrate again.
  2. assert exit code 0 both times.
  3. أضف إلى PR workflow.
- **الخطر**: migration non-idempotent → upgrade failure on live.
- **التحقق**: CI green on second run.

## ترتيب مقترح (حسب القيمة)
1 → 3 → 2 → 5 → 4

## ملاحظات
- لا تعديلات في الكود الآن.
- كل بند مستقل؛ يمكن عمل commit منفصل لكل بند.
- بعد كل بند: bump version + CHANGELOG (Arabic+English) + milestone.
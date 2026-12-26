# خطة Phase 3 لعزل المستأجرين (10 بنود جديدة)

اللغة: بسيطة. لا برمجة في هذا الملف، فقط خطوات.
القاعدة: بند واحد = commit واحد + push إلى GitHub `beam` + bump version + CHANGELOG (عربي+إنجليزي).

الحالة الحالية: version `0.831.0`.

> تحديث 0.844.0: البند 2 (impersonation) والبند 9 (export) أُزيلا مؤقتًا حتى تتوفر صلاحيات platform-operator. البند 7: الأرشفة تمنع الدخول والتحديث والجلسات والمسارات العامة وWebSocket، وسكريبت purge معطّل حتى تُعتمد سياسة حذف.

## ترتيب التنفيذ
1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10

---

## 1. تدفق إنشاء مستأجر (onboarding/provisioning)
- **الهدف**: إنشاء restaurant + admin staff + defaults في transaction واحدة.
- **الملفات**: `backend/src/controllers/tenants.js`, `backend/src/routes/tenants.js`, tests.
- **الخطوات**:
  1. إضافة endpoint `POST /api/tenants` guarded بـ `TENANT_PROVISION_SECRET`.
  2. استخدام systemPool transaction.
  3. bcrypt password hash.
  4. إرجاع restaurant id + admin id (بلا password).
  5. اختبار نجاح + رفض secret خاطئ.
  6. bump `0.832.0`.
- **الخطر**: partial tenant creation.
- **التحقق**: transaction rollback on failure.

## 2. انتحال دعم (impersonation) مع audit
- **الهدف**: السماح لدعم بعرض tenant محدد مع سجل audit.
- **الملفات**: auth middleware, audit controller, tests.
- **الخطوات**:
  1. Add `POST /api/auth/impersonate` with provision secret or support role.
  2. Issue short-lived JWT with `impersonated_by`.
  3. Log to audit_log.
  4. Tests.
  5. bump `0.833.0`.

## 3. عزل النسخ الاحتياطي/الاستعادة (drill)
- **الهدف**: dump/restore per tenant and verify no cross-tenant rows.
- **الملفات**: scripts/backup-check.sh, tests.
- **الخطوات**:
  1. Add script to dump one tenant.
  2. Restore into scratch DB.
  3. Verify counts and markers.
  4. CI optional.
  5. bump `0.834.0`.

## 4. حدود لكل مستأجر (rate limits/quotas)
- **الهدف**: prevent noisy neighbor.
- **الملفات**: middleware/rate-limit.js, tests.
- **الخطوات**:
  1. Add in-memory per-tenant counters.
  2. Configurable limits.
  3. Return 429.
  4. Tests.
  5. bump `0.835.0`.

## 5. ملاحظة tenant في observability
- **الهدف**: include tenant id in logs/metrics.
- **الملفات**: app.js pino, middleware.
- **الخطوات**:
  1. Add request tenant to log fields.
  2. Add metric labels.
  3. Tests for log field.
  4. bump `0.836.0`.

## 6. credentials/webhooks م scope
- **الهدف**: tenant-bound API keys and webhook signatures.
- **الملفات**: new table + controller + tests.
- **الخطوات**:
  1. Migration for tenant_api_keys.
  2. CRUD endpoints.
  3. Webhook signing per tenant.
  4. Tests.
  5. bump `0.837.0`.

## 7. أرشفة/حذف مستأجر (lifecycle)
- **الهدف**: soft delete + retention + hard delete.
- **الملفات**: migration + controller + tests.
- **الخطوات**:
  1. Add `archived_at` to restaurants.
  2. Block login for archived.
  3. Hard delete job after retention.
  4. Tests.
  5. bump `0.838.0`.

## 8. Load test with RLS
- **الهدف**: measure RLS overhead.
- **الملفات**: scripts/load-test.js.
- **الخطوات**:
  1. Add k6/autocannon script.
  2. Compare with/without tenant.
  3. Document results.
  4. bump `0.839.0`.

## 9. تصدير بيانات مستأجر (portability)
- **الهدف**: scoped export.
- **الملفات**: controller + tests.
- **الخطوات**:
  1. Add `GET /api/tenants/:id/export`.
  2. Stream JSON/CSV.
  3. Auth guard.
  4. Tests.
  5. bump `0.840.0`.

## 10. feature flags per tenant
- **الهدف**: tenant-scoped flags.
- **الملفات**: migration + service + tests.
- **الخطوات**:
  1. Add tenant_feature_flags table.
  2. Service getFlag(tenant, key).
  3. Middleware.
  4. Tests.
  5. bump `0.841.0`.

## سياسة commit
كل بند: targeted tests → suite → commit → push beam + feature/tenant-isolation → bump version → CHANGELOG.
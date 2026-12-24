# تقرير عزل المطاعم (Tenant Isolation Report)

**الفرع:** `feature/tenant-isolation` → `beam`
**الإصدار:** 0.814.0
**التاريخ:** 24 ديسمبر 2026

## 1. ملخص

- **الهدف:** عزل مطاعم متعددة في قاعدة بيانات واحدة عبر Row-Level Security (RLS) + تدقيق SQL + leak scanner.
- **النتيجة:** 74 جدول tenant + restaurants (المستأجر) محمية بـ RLS (ENABLE + FORCE). Strict coverage passes (0 gaps). Audit: 769 statements، 714 SCOPED، 48 REVIEW، 7 UNSCOPED، 0 unallowed (allowlist 52). Leak scanner passes (3/3).
- **لا تغيير في الشاشات (no user-visible change).**

## 2. الأدوار (Roles)

| الدور | صلاحيات | استخدام |
|-------|---------|---------|
| rman_app | NOSUPERUSER, NOBYPASSRLS | API (الطلبات العادية) |
| rman_system | NOSUPERUSER, BYPASSRLS | ≤12 مسار cross-tenant |
| restaurant_user | owner (superuser) | هجرات وإصلاحات |

## 3. تصميم الاتصال (Connection Design)

- Design A: `set_config('app.restaurant_id', $1, false)` on checkout + reset on release.
- إضافة median latency: 0.42 ms (هدف < 1 ms).
- Pool size: 10 (PG_POOL_MAX). كل اتصال يُمسح قبل الإرجاع؛ اتصال tainted يُدمَّر.

## 4. Benchmark (Phase 17 re-run, warmup 50, 200 req, concurrency 10)

| المسار | RLS off p95 (ms) | RLS on p95 (ms) | تغيير |
|--------|------------------|-----------------|-------|
| listOrders | 184.81 | 127.27 | -31% |
| createOrder | 138.02 | 126.82 | -8% |
| addItems | 152.50 | 126.87 | -17% |
| listMenu | 93.73 | 76.43 | -18% |
| kdsList | 124.98 | 125.63 | +0.5% |

- **لا تراجع > 10%** (S2 غير مُفعَّل).
- createOrder: إصلاح استنزاف الاتصالات (release قبل استعلامات ما بعد commit) — p95 من 5120ms إلى 127ms.

## 5. Fail-closed Proof

- بدون سياق مطعم: rman_app يقرأ 0 صفوف من كل جداول tenant.
- كتابة (INSERT) بدون سياق: "new row violates row-level security policy".
- rman_app: rolsuper=false, rolbypassrls=false (tests/tenant-role.test.js).

## 6. Pool Bleed Test

- 50 طلب متداخل من مستأجرين A و B через pool size 2 → لا bleed (tests/tenant-pool-bleed.test.js).

## 7. جدول النتائج (Findings)

| المعرف | الشدة | الملف:السطر | الوصف | الإصلاح | الاختبار |
|--------|-------|-------------|-------|---------|---------|
| F1 | Critical | controllers/mfa.js | lookup by staff id + code hash only (cross-tenant write) | join staff row + filter restaurant | tenant-identity-orders |
| F2 | High | controllers/inventory.js | stock keyed by (item, branch) without restaurant | added restaurant_id to PK + scoped writes | inventory tests |
| F3 | Medium | controllers/* (REVIEW) | PK lookups safe only after ownership check | allowlist with named check | tenant-audit |

## 8. Allowlist (52 entries)

- runtime-built WHERE (11): WHERE starts with restaurant_id, appended at runtime.
- child-table statements (12): carry parent id; parent read scoped.
- aggregator intake (8): keyed by channel/order from API key.
- public self-order (1), invoice retry/ops-mail sweeps (2), TRANSFER_SELECT (1), refresh-token lookup (1), restaurants settings writes (3).
- Full list: backend/scripts/tenant-audit-allowlist.json.

## 9. قرارات لم تُحسمها الخطة

- Design A over B for tenant context (session set_config vs SET LOCAL).
- WARMUP 50 for benchmark settling.
- createOrder audit moved inside transaction (best-effort) + release before post-commit queries.

## 10. ما لم يُتحقق

- قاعدة بيانات بحجم production (فقط local PG 19).
- نشر فعلي (Coolify).
- print agent cross-tenant (S4 cleared: RESTAURANT_ID required).

## 11. متابعات (Follow-ups)

- Redis pub/sub for WebSocket rooms (brief §8).
- Subscription/billing layer.
- package-lock.json version sync (0.777.117 vs 0.814.0).
EOF
echo done
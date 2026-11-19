# RMan — نظام إدارة مطعم

API واحد (Express + PostgreSQL + WebSocket) يخدم واجهات `frontend/` من نفس الأصل، ومنشور على VPS واحد عبر **Coolify**.
الدليل الكامل والمرجع لكل قرار: [`docs/PROJECT_GUIDE.md`](docs/PROJECT_GUIDE.md) — حين يختلف هذا الملف مع الدليل، الدليل هو الحاكم.

## الحزمة المعتمدة
Node 24 LTS · Express 5 · PostgreSQL 17 (مورد يديره Coolify) · `ws` · Zod 4 · بلا Redis وبلا nginx وبلا ORM/PM2/TypeScript.
نسخة API واحدة (`replicas=1`) لأن غرف WebSocket في ذاكرة العملية (§3).

## الحالة
الدفعة 0 من §17 مكتملة: هيكل المستودع + صورة Docker + قالب البيئة + الاعتماديات. لا يوجد كود تشغيلي بعد —
`src/` تأتي في الدفعة 2، والجداول في الدفعة 1.

| الدفعة | المحتوى | الحالة |
|--------|---------|--------|
| 0 | `.gitignore` · `.dockerignore` · `README` · `deployment/Dockerfile` · `deployment/.env.example` · `backend/package*.json` | ✅ |
| 1–10 | المخطط، الهيكل اليمشي، الدخول، WebSocket، البيع، المال، ZATCA، الإضافات، الطباعة/offline، CI | ⏳ |

## التشغيل المحلي
```bash
cd backend && npm ci
cp ../deployment/.env.example .env        # عدّل DATABASE_URL
cd ../deployment && docker compose up -d postgres && cd ../backend   # بعد إضافة docker-compose.yml في الدفعة 1؛ قبلها استخدم PostgreSQL محليًا
cd ../database && ./setup.sh && cd ../backend
npm run dev                                # http://localhost:3000/health
```
تفاصيل الطريقة B في §7 من الدليل.

## النشر على Coolify
مستودع خاص واحد (`RMan`) → Build Pack **Dockerfile** → Branch `main` → Base Directory `/` → Dockerfile `deployment/Dockerfile` → port `3000`.
سياق البناء هو **جذر المستودع**، و`.dockerignore` في الجذر ولا يستثني `database/` (الهجرات تعمل داخل الصورة).
المتغيرات السبعة في `deployment/.env.example` تُضبط في Coolify UI، و`DATABASE_URL` من **Internal URL** لمورد PostgreSQL.
الخطوات الكاملة ومعايير القبول: §7C و§17.

## ملاحظات
- لا تُرفع `.env` أبدًا (`.gitignore` يمنعها ويبقي `deployment/.env.example`).
- صورة التشغيل تحتوي `postgresql-client` لتشغيل `database/migrate.sh` كـ Pre-deployment Command.
- الرجوع: Redeploy لإصدار سابق من Coolify، أو `git revert` — لا `push --force` على `main`.

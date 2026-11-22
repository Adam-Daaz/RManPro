# RMan — نظام إدارة مطعم

API واحد (Express 5 + PostgreSQL) يخدم واجهات `frontend/` من نفس الأصل، ومنشور على VPS عبر **Coolify**.
المرجع الكامل للتصميم: [`docs/PROJECT_GUIDE.md`](docs/PROJECT_GUIDE.md).

## الحالة (2026-11-22)
| يعمل ومُختبر | لا يعمل بعد |
|---|---|
| الإقلاع، `/health`، هجرات القاعدة (31 جدولًا) | استعلامات SQL في عدة controllers لا تطابق المخطط: `menu`، `inventory`، `dashboard/overview`، `refunds`، `modifiers`، وإنشاء الطلب (`shift_id`) |
| الدخول (كلمة سر / PIN)، تدوير refresh token، كشف إعادة الاستخدام | WebSocket (بث المطبخ) غير مبني |
| تركيب كل المسارات خلف المصادقة، الواجهات الثابتة، CSP | مسارات موجودة في الدليل وغير منفذة: delivery, customers, staff, reports |
| صورة Docker، CI، سكربت إنشاء أول admin | `tests/legacy/` اختبارات قديمة معطوبة (لا تُشغَّل) |

الفحص السريع: `cd backend && npm test` (يحتاج PostgreSQL مهيأ بالـ seed).

## التشغيل المحلي
```bash
RUN_SEED=true docker compose up --build   # http://localhost:3000 — admin: 0501111111 / Admin@1234 (بيانات تجريبية)
docker compose up --build                 # بلا بيانات تجريبية؛ أنشئ أول مدير بـ create-admin
```

`05_seed.sql` لا يُطبَّق إلا عند `RUN_SEED=true` أو `1`، والافتراضي هو عدم إدخال أي بيانات تجريبية.

## النشر على Coolify (Build Pack = Dockerfile)
1. **قاعدة البيانات:** Resources → New → PostgreSQL 17 (مورد منفصل؛ فعّل النسخ الاحتياطي).
2. **التطبيق:** New Resource → Private Repository (GitHub App) → Branch `main` → Build Pack **Dockerfile**
   → Base Directory `/` → Dockerfile Location `/Dockerfile` → Port `3000` → Health Check Path `/health`.
3. **المتغيرات** (Environment Variables):
   - `DATABASE_URL` = **Postgres URL (internal)** من مورد القاعدة.
   - `JWT_SECRET` = ناتج `openssl rand -hex 32` (التشغيل يفشل بدونه عمدًا).
   - **لا** تضبط `RUN_SEED`؛ الافتراضي (بلا قيمة) لا يُدخل بيانات تجريبية في الإنتاج.
4. فعّل **Auto Deploy**: أي push على `main` يعيد النشر تلقائيًا. الهجرات تعمل عند كل تشغيل للحاوية.
5. **أول مدير** (مرة واحدة، من Application → Terminal):
   ```bash
   ADMIN_PHONE=05xxxxxxxx ADMIN_PASSWORD='كلمة-سر-قوية-10+' RESTAURANT_NAME='اسم المطعم' node scripts/create-admin.js
   ```
6. اترك عدد النسخ `1` (غرف WebSocket المستقبلية في ذاكرة العملية).

## ملاحظات
- لا تُرفع `.env` أبدًا. الأسرار لا قيم افتراضية لها في الإنتاج.
- الرجوع لإصدار سابق: Redeploy من Coolify، أو `git revert` — لا `push --force` على `main`.
- هجرة مُطبَّقة لا تُعدَّل: أنشئ ملف هجرة جديد (migrate.sh يرفض تغيّر بصمة ملف مُطبَّق).

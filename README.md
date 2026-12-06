# RMan — نظام إدارة مطعم

API واحد (Express 5 + PostgreSQL) يخدم واجهات `frontend/` من نفس الأصل، ومنشور على VPS عبر **Coolify**.
المرجع الكامل للتصميم: [`docs/PROJECT_GUIDE.md`](docs/PROJECT_GUIDE.md).

## الحالة (2026-12-01)

| يعمل | ناقص / غير منفّذ |
|---|---|
| الإقلاع، `/health` (يفحص القاعدة)، الهجرات (31 جدولًا) | **الفواتير وZATCA**: الجداول مهاجرة (`invoice_sequences`، `invoice_submissions`) لكن لا controller ولا service لها — لا ترقيم فواتير ولا إرسال للهيئة |
| الدخول (كلمة سر / PIN)، تدوير refresh token، كشف إعادة الاستخدام | **`print-agent`**: يسحب `print_jobs` كل 3 ثوانٍ، يبني ESC/POS فعلًا (`escpos.js`) ويرسله إلى الطابعة (`transport.js`: console/file/tcp)، ولا يعلّم المهمة `printed` إلا بعد قبول النقل للبايتات |
| كل المسارات مركّبة خلف المصادقة (16 راوترًا)، الواجهات الثابتة، CSP | **WebSocket**: مبني (`ws/server.js` + بث من `orders`) لكنه غرفة واحدة `restaurant:<id>` في ذاكرة العملية (نسخة واحدة، بلا اختبار آلي)، وKDS يعود لـ polling كل 60 ثانية |
| menu، inventory، tables، orders، payments/refunds، splits، discounts، modifiers، shifts، customers، delivery، staff، reports، dashboard | **تغطية الاختبارات**: لا اختبارات لمسارات customers، delivery، staff، reports، modifiers، shifts |
| WebSocket لبث الطلبات إلى KDS، طابور offline مع إعادة إرسال idempotent | `tests/*.test.mjs` في الجذر لا تُشغّلها Jest ولا CI |
| صورة Docker، CI (آخر تشغيل على `beam` أخضر)، سكربت أول admin | |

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
6. اترك عدد النسخ `1` (غرف WebSocket في ذاكرة العملية — لا تعمل مع أكثر من نسخة).

## ملاحظات
- لا تُرفع `.env` أبدًا. الأسرار لا قيم افتراضية لها في الإنتاج.
- الرجوع لإصدار سابق: Redeploy من Coolify، أو `git revert` — لا `push --force` على `main`.
- هجرة مُطبَّقة لا تُعدَّل: أنشئ ملف هجرة جديد (migrate.sh يرفض تغيّر بصمة ملف مُطبَّق).

# RMan — نظام إدارة مطعم

API واحد (Express 5 + PostgreSQL) يخدم واجهات `frontend/` من نفس الأصل، ومنشور على VPS عبر **Coolify**.
المرجع الكامل للتصميم: [`docs/PROJECT_GUIDE.md`](docs/PROJECT_GUIDE.md).

## الحالة (2026-12-08)

| يعمل | ناقص / لم يُختبر |
|---|---|
| الإقلاع، `/health` (يفحص القاعدة)، الهجرات (45 جدولًا) | **ZATCA**: controller وservice واختبارات (فاتورة مرقّمة بلا فجوة، QR، retry worker) موجودة، لكن الإرسال الحقيقي إلى الهيئة لم يُشغَّل لعدم وجود CSID |
| الدخول (كلمة سر / PIN / MFA)، تدوير refresh token، كشف إعادة الاستخدام | **`print-agent`**: يبني ESC/POS فعلًا (`escpos.js`) ويرسل عبر `transport.js` (console/file/tcp)، لكنه لم يُختبر على طابعة USB/Bluetooth حقيقية |
| كل المسارات مركّبة خلف المصادقة، الواجهات الثابتة، CSP بلا سكربتات مضمّنة | **WebSocket**: غرفة واحدة `restaurant:<id>` في ذاكرة العملية (نسخة واحدة)؛ KDS يعود لـ polling كل 60 ثانية |
| menu، inventory، tables، orders، payments/refunds، splits، discounts، modifiers، shifts، customers، delivery، staff، reports، dashboard، invoices | **استعادة قاعدة البيانات**: `deployment/restore-check.sh` جاهز، لكن تمرين استعادة كامل لم يُنفَّذ بعد |
| WebSocket لبث الطلبات إلى KDS، طابور offline مع إعادة إرسال idempotent | |
| 42 حزمة اختبار / 1105 اختبارًا خضراء، ESLint نظيف، `npm audit` بلا ثغرات، CI، صورة Docker، سكربت أول admin | |

الفحص السريع: `cd backend && npm test` (يحتاج PostgreSQL مهيأ بالـ seed).

للاختبارات قاعدة مستقلة حتى لا تُمسح بيانات الديمو:
```bash
createdb -U restaurant_user restaurant_test   # مرة واحدة
export RMAN_APP_PASSWORD=local_dev_password RMAN_SYSTEM_PASSWORD=local_dev_password
DATABASE_URL_MIGRATE=postgres://restaurant_user:local_dev_password@localhost:5432/restaurant_test \
  bash database/migrate.sh --with-seed
TEST_DATABASE_URL=postgres://restaurant_user:local_dev_password@localhost:5432/restaurant_test \
  npm test
```

## التشغيل المحلي
```bash
RUN_SEED=true docker compose up --build   # http://localhost:3000 — admin: 0501111111 / Admin@1234 (بيانات تجريبية)
docker compose up --build                 # بلا بيانات تجريبية؛ أنشئ أول مدير بـ create-admin
```

`05_seed.sql` و`39_demo_seed.sql` يُطبَّقان افتراضيًا. للإنتاج الحقيقي عطّلهما بـ `RUN_SEED=false` ثم أنشئ أول مدير بـ `create-admin`.

## النشر على Coolify (Build Pack = Dockerfile)
1. **قاعدة البيانات:** Resources → New → PostgreSQL 17 (مورد منفصل؛ فعّل النسخ الاحتياطي).
2. **التطبيق:** New Resource → Private Repository (GitHub App) → Branch `main` → Build Pack **Dockerfile**
   → Base Directory `/` → Dockerfile Location `/Dockerfile` → Port `3000` → Health Check Path `/health`.
3. **المتغيرات** (Environment Variables):
   - `DATABASE_URL` = رابط `rman_app` (دور التطبيق المحدود) من القاعدة.
   - `DATABASE_URL_SYSTEM` = رابط `rman_system` (المسارات القليلة عبر المطاعم).
   - `DATABASE_URL_MIGRATE` = رابط `restaurant_user` (المالك) للهجرات و`create-admin`.
   - `RMAN_APP_PASSWORD` و`RMAN_SYSTEM_PASSWORD` = كلمتا سر الدورين، نفس ما في الرابطين.
   - `JWT_SECRET` = ناتج `openssl rand -hex 32` (التشغيل يفشل بدونه عمدًا).
   - `RUN_SEED=false` على قاعدة إنتاج حقيقية؛ اتركه فارغًا لنسخة ديمو ببيانات جاهزة.
4. فعّل **Auto Deploy**: أي push على `main` يعيد النشر تلقائيًا. الهجرات تعمل عند كل تشغيل للحاوية.
5. **أول مدير** (مرة واحدة، من Application → Terminal):
   ```bash
   ADMIN_PHONE=05xxxxxxxx ADMIN_PASSWORD='كلمة-سر-قوية-10+' RESTAURANT_NAME='اسم المطعم' node scripts/create-admin.js
   ```
6. اترك عدد النسخ `1` (غرف WebSocket في ذاكرة العملية — لا تعمل مع أكثر من نسخة).

## فحوص الجودة
```bash
cd backend
npx playwright install chromium
BASE_URL=http://localhost:3000 npm run check:mobile   # عرض الهاتف 390/360
```
يفحص أن كل صفحة لا تنزلق جانبياً وأن عناصرها تبقى داخل الشاشة. يعمل أيضاً في CI مع تمرين استعادة القاعدة (`deployment/restore-check.sh`).

## CI (GitHub Actions)

الملف `.github/workflows/ci.yml` يشغّل وظيفتين على كل push/PR:

- `test`: migrations + seed + lint + tests + tenant/RLS/system-pool audits + restore drill + فحص الهاتف (390/360) + E2E smoke + shift blind smoke.
- `fresh-install`: قاعدة فارغة + migration + إنشاء أول مدير + تسجيل الدخول + قائمة فارغة.

## ملاحظات
- لا تُرفع `.env` أبدًا. الأسرار لا قيم افتراضية لها في الإنتاج.
- الرجوع لإصدار سابق: Redeploy من Coolify، أو `git revert` — لا `push --force` على `main`.
- هجرة مُطبَّقة لا تُعدَّل: أنشئ ملف هجرة جديد (migrate.sh يرفض تغيّر بصمة ملف مُطبَّق).

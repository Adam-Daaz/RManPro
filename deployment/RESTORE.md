# استعادة نسخة احتياطية والتحقق منها

نسخة لم تُجرَّب استعادتها ليست نسخة. هذا الملف يجعل التجربة أمرًا واحدًا ونتيجته قابلة للتسجيل، بدل إعادة كتابة أوامر `psql` كل شهر.

- **الأداة:** `deployment/restore-check.sh`
- **القاعدة:** تُنسخ النسخة، تُستعاد في قاعدة **جديدة**، تُقارن أرقامها المالية، ثم تُحذف قاعدة التحقق.
- **لا تُستعاد نسخة فوق قاعدة حيّة مباشرة**، ولا يُشغَّل `--keep` في الإنتاج دون تنظيف لاحق.

## ما يتحقق منه الأمر

لكل جدول من الجداول المالية يُقارن **عدد الصفوف** و**مجموع العمود المالي** بين النسخة والمصدر:

| الجدول | العمود المالي |
|---|---|
| `orders` | `grand_total` |
| `order_items` | `line_total` |
| `payments` | `amount` |
| `refunds` | `amount` |
| `order_discounts` | `amount` |
| `discounts` | `used_count` (عدّاد استخدام، ليس مبلغًا) |
| `shifts` | `counted_cash` |
| `cash_movements` | `amount` |
| `invoice_submissions` | العدد فقط |
| `print_jobs` | العدد فقط |
| `audit_log` | العدد فقط (هل وصل سجل الأفعال كله؟) |
| `sync_batches` | العدد فقط (هل بقي إيصال الدفعات الذي يمنع التكرار؟) |
| `schema_migrations` | العدد فقط (هل الهجرات كلها موجودة؟) |

عدد الصفوف وحده لا يكفي: صف مدفوعات ناقص وصف زائد قد يتعادلان عدديًا. لذلك يُقارن المجموع أيضًا، وأي فرق ولو هللة يفشل.

**رموز الخروج:** `0` نجاح، `1` فرق في الأرقام، `2` فشل الاستعادة نفسها، `64` خطأ استخدام.

## المتطلبات

- `psql` من **نفس إصدار الخادم** (17 في الإنتاج).
- اتصال قادر على `CREATE DATABASE` (دور الـ app في الإنتاج قد لا يملكها — استخدم دور المالك أو `postgres` في رابط `--source-url`).
- نسخة بصيغة SQL نصية:
  ```bash
  pg_dump -Fp --no-owner --no-privileges "$DATABASE_URL_MIGRATE" > rman-$(date +%F-%H%M).sql
  ```
  `--no-owner --no-privileges` تمنع فشل الاستعادة بسبب أدوار غير موجودة على الخادم الجديد.

## التجربة الشهرية (5 دقائق)

```bash
# 1) نسخة + أعداد مرجعية في نفس اللحظة
pg_dump -Fp --no-owner --no-privileges "$DATABASE_URL_MIGRATE" > /tmp/rman-drill.sql
./deployment/restore-check.sh --capture /tmp/rman-counts.txt --source-url "$DATABASE_URL_MIGRATE"

# 2) استعادة والتحقق
./deployment/restore-check.sh \
  --dump /tmp/rman-drill.sql \
  --expected /tmp/rman-counts.txt \
  --source-url "$DATABASE_URL_MIGRATE"
```

السبب في `--capture` قبل الاستعادة: لو قارنّا مع القاعدة الحيّة بعد دقائق من أخذ النسخة، فأي طلب جديد يجعل الفرق طبيعيًا ونحصل على فشل كاذب. بهذا الترتيب نقارن النسخة بلقطة اللحظة نفسها.

على الإنتاج: أوقف الـ API (أو نفّذ التجربة في نافذة هدوء) قبل الخطوتين، وإلا تسرّبت طلبات بين `pg_dump` و`--capture`.

**مثال ناتج ناجح:**

```
== restore-check ==
dump     : /tmp/rman-drill.sql (155634 bytes)
target db: restore_check_1796546103
restored in 0s

table                  rows       expect     sum              result
orders                 32         32         2480.00          ok
payments               17         17         1423.00          ok
refunds                8          8          582.00           ok
schema_migrations      15         15         0                ok
...
PASS: 124 rows across 10 tables restored in 0s, all sums match
```

سجّل في جدول السجل: التاريخ، حجم النسخة، زمن الاستعادة، عدد الصفوف، وناتج PASS/FAIL.

## إذا فشل

| الناتج | المعنى | الفعل |
|---|---|---|
| `FAIL: restore failed` | الملف تالف أو ناقص، أو إصدار `psql` أقدم، أو امتداد مفقود | اقرأ `/tmp/restore-check.log`، أعد أخذ النسخة، تأكد من الإصدار. اعتبر النسخة غير صالحة حتى تثبت العكس |
| `MISMATCH` على جدول | النسخة لا تمثّل القاعدة (نسخة مبتورة/ملف تالف) | لا تعتمدها؛ خذ نسخة جديدة وتحقق قبل حذف القديمة |
| `MISSING TABLES` | النسخة أقدم من المخطط الحالي أو ناقصة | تحقق من الهجرات (`schema_migrations`) |
| `WARN: restored database is empty` | نسخة قاعدة فارغة | تحقق أن `DATABASE_URL_MIGRATE` يشير للقاعدة الصحيحة |

**لا تحذف النسخ القديمة قبل نجاح تحقق النسخة الجديدة.**

## استعادة مستأجر واحد (tenant)

النسخة العامة ترجع كل المطاعم. لو المطلوب مطعم واحد فقط (نقل، أو إرجاع بيانات مستأجر بعد خطأ)، استخدم `backend/scripts/tenant-backup-drill.js`:

1. **نسخة المستأجر**: الدالة `backupTenant(pool, tenantId)` تقرأ كل الجداول اللي فيها `restaurant_id` وترجع JSON بالصفوف. خزّنها في ملف:
   ```bash
   cd backend
   node -e '
     const fs = require("fs");
     const { adminPool } = require("./tests/helpers/db");
     const { backupTenant } = require("./scripts/tenant-backup-drill");
     (async () => {
       const backup = await backupTenant(adminPool, process.env.TENANT_ID);
       fs.writeFileSync("/tmp/tenant-backup.json", JSON.stringify(backup));
       console.log(Object.keys(backup).length, "tables");
       await adminPool.end();
     })();
   '
   ```
2. **الاستعادة**: تُستعاد في قاعدة فيها نفس المخطط والهجرات. لو المستأجر موجود، احذف صفوفه الأول أو استعد في قاعدة جديدة. `restoreTenant(pool, backup)` يشغّل `session_replication_role = replica` عشان ترتيب المفاتيح الأجنبية ما يوقفش، فشغّلها بدور المالك (`DATABASE_URL_MIGRATE`).
3. **التحقق من الصفوف**: قارن عدد الصفوف وكل صف قبل وبعد لكل جدول (نفس اللي يعمله التمرين الأسبوعي):
   ```bash
   TENANT_ID=<tenant-uuid> node scripts/tenant-backup-drill.js
   ```
   يطبع `{"tables":N,"rows":M}` ويفشل بكود 1 لو أي جدول اختلف عدده أو محتواه. التمرين ده **يمسح صفوف المستأجر ثم يرجعها**، فشغّله على مستأجر تجريبي أو نسخة، مش على الإنتاج.
4. **الجدولة**: workflow ‎`.github/workflows/tenant-drill.yml`‎ يشغّل التمرين كل أسبوع (الأحد 03:00 UTC) وعلى الطلب من تبويب Actions. لو فشل، GitHub يبعت إشعار للـ workflow، والـ Summary يوضح الخطوة الفاشلة.

## استعادة حقيقية (كارثة)

1. خذ نسخة من الحالة الحالية إن كانت القاعدة ما زالت تعمل (قد تحتاج التحقيق).
2. استعد في قاعدة **جديدة**: `createdb rman_restore_<date>` ثم `psql -v ON_ERROR_STOP=1 -d rman_restore_<date> -f dump.sql`.
3. تحقق بالأمر نفسه: `--dump ... --expected counts.txt --source-url ...`، وتأكد من `PASS`.
4. أوقف الـ API، بدّل اسم القاعدة (أو غيّر `DATABASE_URL` و`DATABASE_URL_SYSTEM` و`DATABASE_URL_MIGRATE` إلى القاعدة المستعادة)، شغّل الهجرات المعلّقة، ثم أعد تشغيل الـ API.
5. فحوص دخان: `/health`، تسجيل دخول، قائمة طلبات اليوم، فتح وردية وإغلاقها (يجب أن تُنشأ مهمة `shift_report`)، وطباعة تذكرة.
6. سجّل الزمن الفعلي (RTO) وآخر لحظة بيانات موجودة (RPO)، وأبلغ الفريق.

## ما جُرِّب فعليًا هنا

- `pg_dump` للقاعدة المحلية (33 جدولًا) ثم `restore-check.sh`: **PASS**، 124 صفًا في 10 جداول، وكل المجاميع مطابقة (orders 2480.00، payments 1423.00، refunds 582.00، order_discounts 180.00، shifts 260.00، 15 هجرة).
- نسخة بعدها بثوانٍ مع أعداد مزيفة: `MISMATCH` على `payments` و`exit 1`.
- ملف تالف: `FAIL: restore failed` و`exit 2`.
- الملف غير الموجود: رسالة واضحة و`exit 64`.
- بعد كل تشغيل: لا تبقى قاعدة `restore_check_*` (حذف تلقائي).

الأرقام أعلاه من قاعدة تطوير صغيرة؛ زمن الاستعادة في الإنتاج يُقاس من السجل الشهري لا من هنا.

## تمارين العزل والحذف (Phase 5)

- **تمرين النسخ الأسبوعي** (`.github/workflows/tenant-drill.yml`): ينشئ مستأجر ثاني بعلامة معروفة، ينسخ المستأجر الأول، ويفشل لو ظهر أي صف أو علامة من المستأجر الثاني. ثم يستعيد النسخة في قاعدة scratch نظيفة ويتأكد أن المستأجر الأول فقط موجود بنفس الأعداد. أي فشل يفتح GitHub issue تلقائيًا (أو يضيف تعليقًا لو issue مفتوح لنفس المشكلة).
- **تمرين الحذف الشهري** (`.github/workflows/tenant-purge-drill.yml`): ينشئ مستأجر مؤرشف أقدم من مدة الاحتفاظ (120 يومًا)، يشغّل dry-run، ثم `--execute --approved-by "Drill"`، ويتأكد من صف `tenant_purge_log` ووجود ملف النسخة الاحتياطية وقدرتها على الاستعادة في قاعدة scratch.
- **فحص الموبايل** بقى إلزاميًا في CI (بدون `continue-on-error`). لو فشل، الـ PR لا يمر.

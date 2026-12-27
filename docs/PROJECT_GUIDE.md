# 🍽 نظام إدارة مطعم الأصالة — دليل المشروع الشامل

---

## 1. نظرة عامة

نظام متكامل لإدارة مطعم متوسط الحجم يغطي كل دورة العمل اليومية:
من استقبال الطلب على شاشة الكاشير → إرساله للمطبخ لحظياً → تتبع التحضير → الدفع → تقارير المدير.

النظام مبني على معمارية **Monolith مقسّم لطبقات** مع **WebSocket للأحداث اللحظية**، وهو مناسب لمطعم يستقبل 200–600 طلب يومياً.

---

## 2. مكونات النظام

```
RMan/
├── backend/          ← Node.js API (Express + PostgreSQL + WebSocket)
├── frontend/         ← 7 واجهات HTML جاهزة للاستخدام
├── print-agent/      ← خدمة محلية للطباعة الحرارية (ESC/POS) على جهاز الكاشير/المطبخ
├── database/         ← SQL scripts بالترتيب الصح
├── deployment/       ← Docker + سكريبتات النشر (Coolify)
└── docs/             ← هذا الدليل + OpenAPI spec
```

### 2.1 الـ Backend

| الملف | الوظيفة |
|-------|---------|
| `src/index.js` | نقطة الدخول — يشغّل HTTP server + WebSocket على نفس الـ port |
| `src/controllers/orders.js` | منطق الطلبات: إنشاء، تغيير حالة، دفع، حذف بند |
| `src/controllers/auth.js` | تسجيل الدخول، تجديد التوكن، تغيير كلمة السر |
| `src/controllers/menu.js` | CRUD الفئات والأصناف + ربط المخزون |
| `src/controllers/inventory.js` | المخزون: إضافة، خصم، تقارير، تنبيهات |
| `src/controllers/tables.js` | الطاولات: قائمة، إنشاء، تعديل، تغيير الحالة |
| `src/controllers/customers.js` | العملاء: بحث، إنشاء، سجل الطلبات، نقاط الولاء |
| `src/controllers/delivery.js` | الديليفري: طلبات التوصيل، تعيين سائق، تحديث حالة التوصيل |
| `src/controllers/shifts.js` | الوردية ودرج النقد: فتح، إغلاق، النقد المتوقع والفرق، تقرير الفروقات |
| `src/controllers/payments.js` | الدفع الكلي/الجزئي، المرتجعات، المفاتيح الحاجزة |
| `src/controllers/modifiers.js` | مجموعات الإضافات والأحجام ومكونات الوجبات |
| `src/controllers/splits.js` | تقسيم ودمج الفواتير ونقل الطاولات |
| `src/controllers/discounts.js` | الخصومات والأكواد وسقوف الموافقة |
| `src/controllers/print.js` | طابور الطباعة وإعادة المحاولة والطابعات |
| `src/controllers/dashboard.js` | ملخص اللوحة: مخزون منخفض، وردية مفتوحة، آخر الطلبات |
| `src/controllers/staff.js` | الموظفين، الورديات، الحضور، الرواتب |
| `src/controllers/reports.js` | تقارير اللوحة: KPIs، مبيعات، أفضل الأصناف، طرق الدفع |
| `src/routes/*.js` | 16 راوترًا تُركَّب كلها في `app.js` |
| `src/schemas/*.js` | مخططات Zod (+ `schemas/index.js`) |
| `src/services/auth-session.js` | إصدار وتدوير refresh token وكشف إعادة الاستخدام |
| `src/middleware/auth.js` | التحقق من JWT + Role guards |
| `src/middleware/validate.js` | التحقق من المدخلات بـ Zod + Global error handler |
| `src/ws/server.js` | WebSocket server: غرفة واحدة لكل مطعم + broadcast + auth |
| `src/docs/openapi.yaml` | مواصفة كاملة لكل الـ API |
| `src/docs/swagger.js` | Swagger UI على `/api/docs` |

> **منفّذ (ج12+ / إنتاج):** `src/controllers/invoices.js`، `src/services/zatca.js` — إصدار فاتورة (idempotent)، ترقيم بلا فجوات، QR (TLV/base64)، سجل إرسال + إعادة محاولة + backoff، onboarding CSID (compliance + production)، توليد CSR (node-forge)، توقيع RSA-SHA256، سلسلة hash (ICV/PIH)، XML UBL 2.1، fallback mock.
> **غير موجود:** `src/ws/client.js` — كل صفحة تفتح WebSocket مباشرة (مثال: `frontend/js/kds.js`).

### 2.2 الـ Frontend (7 واجهات)

| الملف | الوظيفة | المستخدم |
|-------|---------|---------|
| `login.html` | تسجيل الدخول — يوجّه تلقائياً حسب الدور | الجميع |
| `pos.html` | نقطة البيع — طاولات + منيو + إنشاء طلب | الكاشير / النادل |
| `kds.html` | شاشة المطبخ — طلبات بالوقت + ألوان حسب الحالة | الشيف |
| `dashboard.html` | لوحة المدير — KPIs + رسوم بيانية + تنبيهات | المدير / الأدمن |
| `driver.html` | واجهة السائق — طلبات التوصيل المعيّنة له + تحديث حالة التوصيل | السائق |
| `menu-admin.html` | إدارة المنيو — إضافة وتعديل الفئات والأصناف | المدير |
| `api-docs.html` | Swagger UI التفاعلي | المطوّر |

منطق كل واجهة في `frontend/js/<الاسم>.js` (login، pos، kds، dashboard، driver، menu-admin، api-docs) بالإضافة إلى `frontend/js/offline-queue.js` و`frontend/js/sync-client.js` للعمل بلا شبكة ومزامنة الكتالوج.

### 2.3 قاعدة البيانات (45 جدولًا)

| الجدول | يخزّن |
|--------|-------|
| `restaurants` | بيانات المطعم والضريبة |
| `tables` | الطاولات وحالتها |
| `staff` | الموظفين والأدوار |
| `categories` | فئات المنيو |
| `menu_items` | الأصناف والأسعار |
| `customers` | العملاء ونقاط الولاء |
| `orders` | الطلبات بكل تفاصيلها |
| `order_items` | بنود كل طلب |
| `inventory_items` | مخزون الخامات |
| `inventory_usage` | ارتباط الخامة بالصنف (كمية لكل وحدة) |
| `inventory_transactions` | سجل كل حركات المخزون |
| `schedules` | ورديات الموظفين |
| `attendance` | سجل الحضور والانصراف |
| `refresh_tokens` | توكنات تجديد الجلسة |
| `login_attempts` | لمنع Brute Force |
| `shifts` | ورديات الكاشير: النقد الافتتاحي/الختامي، المتوقع، الفرق، الحالة |
| `cash_movements` | نقد يخرج من الدرج خارج المبيعات: مصروف (`paid_out`) أو سحب للخزنة (`cash_drop`) مع السبب |
| `audit_log` | سجل تدقيق إضافي (append-only): الفاعل ودوره والفعل والكيان ولقطة التفاصيل |
| `payments` | كل دفعة (كلي/جزئي/مقدم) مع طريقة الدفع والمفتاح الحاجز |
| `refunds` | المرتجعات وإلغاء الدفع مع السبب والاعتماد |
| `order_status_log` | سجل تغيّر حالة كل طلب (من/إلى/من غيّر/متى) |
| `order_item_status_log` | سجل تغيّر حالة كل بند على حدة (append-only) |
| `idempotency_keys` | مفاتيح منع تكرار الدفع (scope + key + الاستجابة + TTL) |
| `invoice_sequences` | تسلسل رقم الفاتورة لكل فرع/سنة |
| `invoice_submissions` | سجل إرسال الفواتير لهيئة الزكاة ومحاولاتها |
| `modifier_groups` | مجموعات الإضافات (إلزامية/اختيارية، min/max) |
| `modifiers` | خيارات الإضافات والأحجام وأسعارها |
| `menu_item_modifier_groups` | ربط الصنف بمجموعات الإضافات |
| `order_item_modifiers` | اختيارات العميل مع سعرها وقت البيع |
| `combo_components` | مكوّنات الوجبات المركبة |
| `order_splits` | تقسيم الفاتورة بين أشخاص/بنود وحالة كل جزء |
| `discounts` | تعريفات العروض والأكواد والحدود |
| `order_discounts` | الخصومات المطبقة ومن وافق عليها |
| `print_jobs` | طابور الطباعة (تذكرة/فاتورة/إشعار) وحالته |
| `sync_batches` | إيصال كل دفعة مزامنة ونتيجتها، فلا تُطبَّق دفعة مرتين |

**Triggers تلقائية:**
- خصم المخزون فور تأكيد الطلب
- إعادة حساب إجمالي الطلب عند تغيير أي بند
- تنبيه عند وصول المخزون للحد الأدنى

---

## 3. التقنيات المستخدمة

**المبدأ:** أقل حزمة ممكنة. النظام يعمل على **VPS واحد مع Coolify**، وكل تقنية تُضاف يجب أن تبرّر استهلاكها للذاكرة وصيانتها. لا نضيف خدمة إلا لمشكلة قائمة.

**بصمة الموارد المتوقعة (نسخة واحدة):** Coolify + Traefik ≈ 0.8–1.2 GB، PostgreSQL ≈ 0.2–0.4 GB، الـ API ≈ 0.15–0.25 GB → **4 GB RAM تكفي**، والذروة وقت بناء الصورة على نفس السيرفر (انظر §6).

### Backend
| التقنية | الإصدار | لماذا |
|---------|---------|-------|
| Node.js | **24 LTS** | Node 20 انتهى دعمه في 2026-04-30؛ 24 مدعوم حتى 2028 (و26 Active LTS بديل لاحق) |
| Express | 5.x | REST خفيف بلا build step، ومتوافق مع Node 24 |
| PostgreSQL | **17** — مورد يديره Coolify | علائقية + Generated Columns + Triggers + `pg_advisory_lock` للهجرات |
| ws | 8.x | WebSocket داخل نفس العملية — بلا وسيط |
| jsonwebtoken | 9.x | مصادقة stateless للأجهزة المتعددة |
| bcryptjs | 3.x | **بدل `bcrypt` الأصلي**: بلا تجميع native على Alpine، فلا ينكسر مع ترقية Node |
| Zod | 4.x | Validation لكل input قبل الوصول للـ DB |
| pino + pino-http | 9.x | لوجات JSON — Coolify يعرض stdout فقط |
| helmet | 8.x | Security Headers (HSTS, CSP, X-Frame-Options) داخل Node |
| express-rate-limit | 8.x | Rate limiting داخل Node — لا nginx في مسار Coolify |
| compression | 1.x | ضغط الاستجابات |
| swagger-ui-express | 5.x | توثيق تفاعلي من `openapi.yaml` |
| qrcode / xmlbuilder2 | 1.5 / 3.1 | QR (TLV → base64) وXML UBL 2.1 لفاتورة ZATCA |
| node:crypto (مدمج) | — | توقيع وتجزئة ZATCA بلا مكتبة إضافية |
| node-thermal-printer | 4.2 | **في `print-agent/` فقط** — لا يدخل صورة الـ API |

### Frontend
| التقنية | لماذا |
|---------|-------|
| HTML/CSS/JS خالص | بلا build step، يعمل على أي جهاز، ويُخدَّم من نفس Express |
| IBM Plex Sans Arabic | خط عربي واضح في بيئة العمل |
| **لا Chart.js** | `dashboard.html` يعرض بطاقات KPI فقط؛ لا رسوم بيانية ولا `frontend/js/vendor/` |
| WebSocket API | real-time بين POS والمطبخ على نفس الدومين (`wss://`) |
| Service Worker + `localStorage` | عمل بلا شبكة + مزامنة ما بعدها (§16.11) — الطابور في `localStorage` بمفتاح `rman-offline-queue`، بلا IndexedDB |

**قرار مهم:** الـ API يخدم `frontend/` كملفات ثابتة على نفس الأصل (`express.static`). النتيجة: **لا CORS**، والـ WebSocket على نفس الدومين.

### Infrastructure (Coolify على VPS)
| التقنية | الوظيفة |
|---------|---------|
| Coolify 4.x | النشر من Git، متغيرات البيئة، مهام مجدولة، لوجات |
| Traefik (من Coolify) | Reverse proxy + SSL تلقائي + تحويل 80→443 — **لا nginx ولا certbot** |
| Docker (Build Pack: Dockerfile) | صورة متعددة المراحل، مستخدم غير جذري |
| PostgreSQL 17 — **مورد Coolify** | قاعدة واحدة يديرها Coolify: شبكة داخلية، نسخ مجدول، ترقية بضغطة |
| Cloudflare R2 (أو S3) | نسخة احتياطية خارج السيرفر (§11) |
| GitHub Actions | CI: `npm ci` + test + lint قبل النشر |

### Testing
| التقنية | الوظيفة |
|---------|---------|
| Jest 30 | Test runner |
| ESLint 9 (flat config) | `npm run lint` — بوابة CI، بلا حزم إضافية في الإنتاج |
| Supertest 7 | اختبار HTTP endpoints |
| Jest Mocks | محاكاة DB بلا اتصال حقيقي |

### ما لا نستخدمه الآن (بوعي)
| غير مستخدم | السبب |
|-----------|-------|
| **Redis** | نسخة API واحدة: الغرف في الذاكرة، الكاش غير مطلوب، والطابور في Postgres. يُضاف فقط عند التوسع الأفقي أو إدخال BullMQ |
| **nginx / certbot** | Traefik من Coolify يقوم بالمهمتين؛ لا `nginx/` في المستودع |
| **ORM (Prisma/Knex)** | ملفات SQL مرتبة + `pg_advisory_lock` كافية وتوفّر طبقة كاملة |
| **PM2** | Docker/Coolify يدير العملية ويعيد تشغيلها عبر Healthcheck |
| **TypeScript** | يفرض build step ويكسر مبدأ «بلا build»؛ يُعاد النظر عند دخول مطوّر ثانٍ أو تعقّد ZATCA |
| **BullMQ / تخزين S3 للملفات** | لا مهام ثقيلة ولا ملفات مرفوعة الآن؛ `print_jobs` و`invoice_submissions` هما الطابور |

**قيد معماري:** الـ WebSocket والغرف داخل ذاكرة العملية → **نسخة API واحدة (`replicas=1`)**. التوسع الأفقي يحتاج Redis pub/sub أولًا، ووقتها فقط يُضاف Redis.

---

## 4. أدوار المستخدمين والصلاحيات

| الدور | الصلاحيات |
|-------|-----------|
| `admin` | كل شيء بدون قيود |
| `manager` | إدارة كاملة + تقارير + منيو + مخزون + موظفين |
| `cashier` | إنشاء طلبات + دفع + تفعيل/إيقاف الأصناف |
| `waiter` | إنشاء طلبات + تحديث حالتها |
| `chef` | عرض الطلبات + تحديث الحالة (preparing → ready) فقط |
| `driver` | طلبات الديليفري المعيّنة له فقط: عرضها وتحديث حالة التوصيل (بدون تعديل أسعار أو دفع) |

**الوردية ودرج النقد:** `cashier` يفتح ويغلق ورديته ويسجّل النقد المعدود، ويسجّل ما يخرج من الدرج (مصروف أو سحب للخزنة) بسببه؛ و`manager` / `admin` يراجعون تقرير الفروقات ويعتمدون الإغلاق ويعتمدون المصروف فوق سقف الكاشير. لا يمكن لأي دور تعديل وردية أُغلقت واعتُمدت.

**صلاحيات التوسعات (§16):**
- **المرتجعات:** طلب المرتجع لـ `cashier` / `manager` / `admin`، والاعتماد لـ `manager` / `admin` فقط؛ أي مرتجع فوق الحد المعرّف يحتاج اعتمادًا صريحًا.
- **الخصومات:** `cashier` يطبّق خصمًا ضمن سقفه فقط (`DISCOUNT_CASHIER_LIMIT`، افتراضي 100، ويتشدّد بسقف الكود نفسه `requires_approval_over`)، وفوقه يُرفض بـ`403 discount_requires_approval` ويُطلب مدير. الخصم اليدوي بسبب إلزامي (`400 reason_required`)، وقيمة كود النسبة أو الثابت تُحسب على الخادم لا من جسم الطلب، و`applied_by` دائمًا من التوكن، ومن يتجاوز السقف بيد مدير يُسجّل في `approved_by`؛ تعريف العروض والأكواد لـ`manager` / `admin`.
- **التقسيم/الدمج/النقل:** `cashier` / `manager`؛ ممنوع بعد `paid` أو على طلب داخل وردية مغلقة.
- **الطباعة:** إعادة الطباعة للكاشير مع تسجيل السبب بعد المرة الأولى؛ إدارة الطابعات والأعطال لـ `manager`.
- **الفواتير:** الإصدار تلقائي بعد الدفع؛ إعادة الإرسال للهيئة لـ `manager` / `admin`؛ لا دور يعدّل فاتورة صادرة (التصحيح بإشعار دائن).
- **المزامنة offline:** تُنسب العملية لصاحب الجلسة والوردية، وتُرفض لو الجهاز غير مُسجَّل.
- **تعدد الفروع:** كل دور يعمل داخل فرعه فقط (`restaurant_id` من التوكن)؛ لا وصول لبيانات فرع آخر حتى لـ `manager`، وتقارير التجميع عبر الفروع لـ `admin` فقط.

**طريقة الدخول:**
- `admin` / `manager` → رقم جوال + كلمة سر
- `cashier` / `waiter` / `chef` / `driver` → رقم جوال + PIN (6 أرقام)

---

## 5. الـ API Endpoints

### Health (بلا مصادقة)
```
GET /health   ← 200 + حالة DB — يستخدمه Coolify Health Check و§17
```

> كل مسارات الـ API تحت `/api`، أما `/health` و`/ws` فعلى الجذر ويجب تسجيلهما **قبل** `express.static` وإلا التقطهما ملف ثابت.

### Auth
```
POST /api/auth/login            ← دخول بكلمة سر أو PIN
POST /api/auth/refresh          ← تجديد التوكن
POST /api/auth/logout           ← خروج + إلغاء الجلسة
POST /api/auth/change-password  ← تغيير كلمة السر
```

### Orders
```
GET    /api/orders                    ← قائمة + فلاتر (status, date, table)
GET    /api/orders/:id                ← تفاصيل طلب
POST   /api/orders                    ← طلب جديد
PATCH  /api/orders/:id/status         ← تغيير الحالة
PATCH  /api/orders/:id/pay            ← دفع
PATCH  /api/orders/:id/items/:itemId/status  ← حالة بند واحد (preparing / ready / served)
PATCH  /api/orders/:id/items/status          ← عدة بنود (كل بنود وحدة إنتاج) دفعة واحدة
POST   /api/orders/:id/items/:itemId/cancel  ← إلغاء بند مع اختيار تصرف المخزون
```

**تسلسل حالات الطلب:**
```
pending → confirmed → preparing → ready → served → paid
أي حالة → cancelled
```

> طلبات الديليفري لا تمر بـ `served` (دي للطلبات على الطاولة) — تسلسلها في قسم Delivery تحت.

### Payments & Refunds
```
POST   /api/orders/:id/payments          ← دفعة كاملة أو جزئية (Idempotency-Key إلزامي)
GET    /api/orders/:id/payments          ← المدفوعات والمرتجعات على الطلب
POST   /api/orders/:id/refund            ← مرتجع كلي/جزئي (سبب + طريقة + اعتماد حسب الحد)
GET    /api/refunds?status=&from=&to=    ← قائمة المرتجعات (cashier | manager | admin)
PATCH  /api/refunds/:id/approve          ← اعتماد أو رفض (manager | admin، ومنشئ المرتجع لا يعتمده إلا admin)
GET    /api/orders/:id/status-history    ← سجل تغيّر الحالة الكامل
```

**حالة السداد:** تُضاف للطلب `payment_status` = `unpaid | partial | paid | partially_refunded | refunded`، ولا يصبح الطلب `paid` إلا عندما يساوي مجموع المدفوعات إجماليه. التفاصيل في §16.1 و§16.2.

**قواعد المرتجع:** لا يُنشأ مرتجع على طلب بلا دفعات، ولا يتجاوز مجموع المرتجعات غير المرفوضة المبلغ المحصّل. يُقبل `reason_code` من قائمة القاعدة (`wrong_order | quality | customer_cancel | duplicate | correction | other`، افتراضي `other` مع ملاحظة إلزامية) و`refund_method` (`cash | card | original`) و`payment_id` اختياري؛ المرتجع يُربط بالوردية المفتوحة (`shift_id`) وبوردية البيع (`original_shift_id`)، فيُخصم النقدي المعتمد من `expected_cash` عند الإغلاق.

**سقف الاسترداد حسب الدور:** الكاشير ينشئ مرتجعًا حتى `REFUND_CASHIER_LIMIT` (افتراضيًّا 200.00)، وفوقه يُرفض بـ`403 refund_above_limit` ويُطلب مدير. المدير والـadmin بلا سقف، لكن الاعتماد يبقى لفصل المهام: من أنشأ المرتجع لا يعتمده إلا `admin`.

**سجل التدقيق:** `audit_log` يُكتب داخل نفس معاملة الفعل (وإن لم تُكتب لا يُعتمد الفعل)، والفاعل دائمًا من التوكن لا من جسم الطلب. الأفعال المسجّلة: `shift.opened`, `shift.closed`, `discount.applied`, `discount.removed`, `refund.created`, `refund.approved`, `refund.rejected`, `cash_movement.created`, `menu_item.updated`, `menu_item.deactivated`, `menu_item.availability`, `category.updated`, `category.deactivated`. تغيير السعر يسجّل `details.changes.price = { before, after }`، ورقم الفئة/الاسم كذلك — الحقول التي تغيّرت فقط، فإعادة إرسال نفس السعر لا تُنتج سطرًا جديدًا. التفاصيل لقطة وقت الفعل: مثلاً إغلاق الوردية يسجّل الافتتاحي والمبيعات النقدية والمرتجعات والمصاريف والسحب والمتوقع والمعدود والفرق، فيمكن شرح أي عجز بعد أشهر بلا الاعتماد على أرقام تغيّرت. القراءة لـ`admin` / `manager` فقط ومحصورة بمطعم التوكن، والجدول لا يُعدَّل ولا يُحذف من التطبيق.

**العزل بين المطاعم:** كل جلب بمعرّف (طلب، استرداد، تقسيم، خصم، طاولة، مهمة طباعة) مقيّد بـ`restaurant_id` المأخوذ من التوكن، وليس بالمعرّف وحده. قراءة الاستردادات والخصومات وقائمة مهام الطباعة تتطلب مصادقة. هذا يمنع توكن مطعم من قراءة أو تعديل بيانات مطعم آخر.

### Delivery (`driver.html` + شاشة الكاشير)
```
GET    /api/delivery/orders?status=&date=   ← طلبات الديليفري + فلاتر
GET    /api/delivery/orders/:id             ← تفاصيل الطلب + العنوان + السائق
GET    /api/delivery/drivers                ← السائقون وحالتهم (available | busy)
POST   /api/delivery/:id/assign             ← تعيين سائق (driver_id)
PATCH  /api/delivery/:id/status             ← out_for_delivery | delivered | failed
GET    /api/delivery/my-orders              ← طلبات السائق الحالي فقط (من التوكن)
```

**بيانات الديليفري:** تُخزَّن في جدول `orders` نفسه — `order_type = 'delivery'` + `delivery_address` + `delivery_fee` + `driver_id` (FK → `staff.id` حيث الدور `driver`). لا توجد جداول جديدة لهذا القسم.

**التعيين ليس حالة طلب:** `POST /api/delivery/:id/assign` يسجّل `driver_id` فقط ولا يغيّر حالة الطلب؛ الحالة تنتقل إلى `out_for_delivery` عند خروج السائق.

**تسلسل حالة طلب الديليفري:**
```
pending → confirmed → preparing → ready → out_for_delivery → delivered → paid
أي حالة → failed → cancelled
```

**الصلاحيات:** السائق يرى طلباته المعيّنة فقط عبر `/api/delivery/my-orders` (مقيّدة بـ`req.user.sub`، ولوحة التحكم/المدير يحصلون على قائمة فارغة)، ويحدّث حالة التوصيل لطلباته المعيّنة فقط وبالحالات `out_for_delivery | delivered | failed` (أي طلب غير مسنَد إليه أو محاولة إلغاء تُرفَض بـ403)؛ قائمة `/api/delivery/orders` وتفاصيلها للـ`cashier` / `manager` / `admin` فقط، وهم من يعيّن السائق ويحدّث حالة أي توصيل. الدفع من صلاحيات `cashier` / `manager` / `admin`. أي تغيير في حالة التوصيل يُبثّ عبر WebSocket لكي تتحدّث شاشة الكاشير فورًا.

### Shifts & Cash Drawer (`pos.html` — وردية الكاشير ودرج النقد)
```
GET    /api/shifts/current           ← الوردية المفتوحة للكاشير الحالي (أو null)
POST   /api/shifts/open             ← فتح وردية + النقد الافتتاحي (opening_cash)
POST   /api/shifts/:id/close        ← إغلاق: النقد المعدود (counted_cash) + ملاحظات
POST   /api/shifts/:id/cash-movements ← مصروف من الدرج (paid_out) أو سحب للخزنة (cash_drop)
GET    /api/shifts/:id/cash-movements ← الحركات + حالة الدرج الحالية
GET    /api/shifts?from=&to=&staff_id= ← قائمة الورديات + حالتها
GET    /api/shifts/:id              ← تفاصيل وردية + ملخص المبيعات حسب طريقة الدفع
GET    /api/shifts/:id/orders       ← الطلبات والدفعات المحسوبة على الوردية
GET    /api/shifts/report/differences?period=today|week|month  ← تقرير الفروقات
GET    /api/audit?action=&entity_type=&entity_id=&actor_id=&from=&to=&limit=  ← سجل الأفعال الحساسة (admin / manager)
PATCH  /api/shifts/:id/approve      ← اعتماد الإغلاق (manager / admin)
```

**جدول `shifts`:**

| العمود | يخزّن |
|--------|-------|
| `id` / `restaurant_id` | معرّف الوردية والمطعم |
| `staff_id` | الكاشير صاحب الوردية (FK → `staff.id`) |
| `opened_at` / `closed_at` | وقت الفتح والإغلاق |
| `opening_cash` | النقد الافتتاحي في الدرج |
| `expected_cash` | النقد المتوقع عند الإغلاق (محسوب آليًا) |
| `counted_cash` | النقد المعدود فعليًا |
| `difference` | `counted_cash - expected_cash` (سالب = عجز، موجب = زيادة) |
| `status` | `open` \| `closed` \| `approved` |
| `notes` | ملاحظات الإغلاق أو سبب الفرق |

**معادلة النقد المتوقع:**
```
expected_cash = opening_cash + المبيعات النقدية - المرتجعات النقدية - المسحوبات النقدية
```

**قواعد الوردية:**
- وردية مفتوحة واحدة فقط لكل كاشير في نفس الوقت (Unique partial index على `staff_id` حيث `status = 'open'`).
- الفتح والإغلاق مقيّدان بالمطعم؛ الكاشير يفتح ويغلق ورديته فقط، و`manager/admin` يستطيعان إغلاق أي وردية في مطعمهما. إغلاق وردية مغلقة يُرفض بـ409.
- لا يُقبل دفع نقدي بدون وردية مفتوحة؛ الطلب يُرفض بـ `409 SHIFT_NOT_OPEN`.
- كل دفعة نقدية تُربط بورديتها عبر `payments.shift_id` (والمرتجعات عبر `refunds.shift_id`) لضمان دقة الحساب حتى لو تغيّر وقت الإغلاق، مع بقاء `orders.shift_id` للوردية التي أُنشئ فيها الطلب.
- **معادلة الدرج:** `expected_cash = opening_cash + المدفوعات النقدية − المرتجعات النقدية المعتمدة − المصاريف (paid_out) − السحب للخزنة (cash_drop)`. نفس المعادلة تُحسب لحظيًا في `GET /api/shifts/current` و`GET /api/shifts/:id/cash-movements` (كائن `drawer`)، وعند الإغلاق، وفي تقرير Z.
- **سقف المصروف:** الكاشير يصرف حتى `CASH_PAYOUT_CASHIER_LIMIT` (افتراضيًا 200)؛ فوقه `403 payout_requires_approval` ويُسجَّل اعتماد المدير في `approved_by`. ولا يمكن لأي دور أن يُخرج أكثر مما في الدرج (`400 insufficient_drawer` مع المبلغ المتاح)، والسحب للخزنة لا يمر بسقف.
- **أسباب الحركة:** `paid_out` ← `supplies | maintenance | transport | staff_advance | other`، و`cash_drop` ← `mid_shift | safe_deposit`؛ رمز لا يطابق النوع يُرفض 400، و`other` يحتاج ملاحظة. القيد نفسه موجود في القاعدة.
- الفرق يُقارن بحد تسامح اختياري في `restaurants`؛ تجاوزه يُظهر تنبيهًا في `dashboard.html` ويستوجب ملاحظة.
- بعد `approved` تُقفل الوردية نهائيًا (لا تعديل ولا حذف)، وأي تصحيح يتم بقيد جديد مع سبب.

**العلاقة بالتقارير:** `GET /api/reports/payment-breakdown` يعرض صافي كل طريقة دفع (المحصّل ناقص المرتجعات المعتمدة)، ومطابقة الدرج الفعلية تكون من `GET /api/shifts/report/differences` لأنها مرتبطة بوردية وكاشير محددين.

### Tables (`pos.html` — شبكة الطاولات)
```
GET    /api/tables              ← كل الطاولات + الحالة + الطلب المفتوح عليها
PATCH  /api/tables/:id          ← تغيير حالة الطاولة: free | occupied | reserved | cleaning
```

**علاقة الطاولة بالطلب:** `POST /api/orders` يقبل `table_id`؛ تُصبح الطاولة `occupied` تلقائياً عند أول طلب مفتوح، وتعود `free` عند `paid` أو `cancelled`.

### Splits, Merge & Transfer
```
POST   /api/orders/:id/splits             ← تقسيم بالمبلغ أو بالبنود
GET    /api/orders/:id/splits
POST   /api/orders/:id/splits/:splitId/pay
DELETE /api/orders/:id/splits/:splitId    ← إلغاء تقسيم قبل الدفع فقط
POST   /api/orders/:id/merge              ← دمج بنود طلب آخر غير مدفوع
POST   /api/orders/:id/transfer           ← نقل الطلب لطاولة أخرى
```

### Discounts
```
GET    /api/discounts?active=            ← العروض والأكواد (مسجّل: POS)
POST   /api/discounts                    ← تعريف عرض/كود
PATCH  /api/discounts/:id
DELETE /api/discounts/:id                ← تعطيل (لا حذف لو استُخدم)
GET    /api/discounts/validate?code=     ← للـ POS قبل التطبيق
POST   /api/orders/:id/discounts         ← تطبيق كود/خصم يدوي (سبب + اعتماد)
DELETE /api/orders/:id/discounts/:rowId
POST   /api/promotions/preview             ← يقيّم العروض التلقائية لسلة أو لطلب محفوظ غير مدفوع (للكاشير)
POST   /api/orders/:id/promotions/auto-apply ← يحسب العروض التلقائية ويعيد إجماليات الطلب
```

### Customers
```
GET    /api/customers?search=&page=   ← بحث بالجوال أو الاسم + صفحات
GET    /api/customers/:id             ← بيانات العميل + رصيد النقاط
GET    /api/customers/:id/orders      ← سجل طلبات العميل
POST   /api/customers                 ← عميل جديد
PATCH  /api/customers/:id             ← تعديل بيانات العميل
POST   /api/customers/:id/loyalty     ← إضافة/استبدال نقاط (مع سبب وربط بالطلب)
```

**الربط بالطلبات:** `POST /api/orders` يقبل `customer_id` أو `customer_phone`؛ لو الرقم غير موجود يُنشأ عميل جديد تلقائياً ويُربط بالطلب.

### Menu
```
GET    /api/menu/public              ← للعملاء (QR) — بدون مصادقة
GET    /api/menu/categories          ← الفئات مع عداد الأصناف
POST   /api/menu/categories          ← فئة جديدة
PATCH  /api/menu/categories/reorder  ← إعادة ترتيب
GET    /api/menu/items               ← أصناف مع فلاتر + صفحات
POST   /api/menu/items               ← صنف جديد مع ربط المخزون
PATCH  /api/menu/items/:id           ← تعديل (manager / admin)
PATCH  /api/menu/items/:id/availability ← مفتاح «نفدت» (كل أدوار الخط: admin / manager / cashier / waiter / chef)
PATCH  /api/menu/items/:id/toggle    ← تفعيل/إيقاف سريع
DELETE /api/menu/items/:id           ← حذف (أو تعطيل لو ليه تاريخ)
```

### Modifiers (الإضافات والأحجام والوجبات)
```
GET    /api/menu/modifier-groups              ← المجموعات وخياراتها
POST   /api/menu/modifier-groups              ← مجموعة (single/multi، min/max، إلزامية)
PATCH  /api/menu/modifier-groups/:id
DELETE /api/menu/modifier-groups/:id
POST   /api/menu/modifier-groups/:id/modifiers ← خيار جديد (اسم، فرق سعر، حجم)
PATCH  /api/menu/modifiers/:id
POST   /api/menu/items/:id/modifier-groups    ← ربط المجموعات بالصنف
GET    /api/menu/items/:id/modifiers          ← ما يعرضه الـ POS
POST   /api/menu/items/:id/combo              ← مكوّنات الوجبة المركبة
```

### Inventory
```
GET  /api/inventory                 ← قائمة + فلتر low_stock
GET  /api/inventory/alerts          ← الأصناف عند الحد الأدنى
GET  /api/inventory/report          ← تقرير القيمة الكاملة
POST /api/inventory                 ← صنف جديد
POST /api/inventory/:id/adjust      ← تعديل يدوي (شراء/هدر/جرد)
POST /api/inventory/bulk-purchase   ← استلام بضاعة متعددة
GET  /api/inventory/:id/transactions ← سجل الحركات
```

### Staff
```
GET    /api/staff                     ← قائمة الموظفين (manager | admin — تتضمن الراتب و`branch_id`/`branch_name`)
POST   /api/staff                     ← موظف جديد (`branch_id` اختياري، يُتحقق أنه فرع نفس المطعم)
PATCH  /api/staff/:id                 ← تعديل (بما فيه `branch_id: null` لإلغاء الإسناد)
DELETE /api/staff/:id                 ← تعطيل (ليس حذف)
GET    /api/staff/schedules?week=...  ← جدول الأسبوع
POST   /api/staff/schedules           ← وردية جديدة
DELETE /api/staff/schedules/:id       ← حذف وردية
POST   /api/staff/:id/check-in        ← تسجيل حضور (نفس الموظف أو manager | admin)
POST   /api/staff/:id/check-out       ← تسجيل انصراف (نفس الموظف أو manager | admin)
GET    /api/staff/:id/attendance      ← سجل الشهر (manager | admin)
GET    /api/staff/payroll?month=...   ← تقرير الرواتب
```

### Reports (لوحة `dashboard.html` — manager | admin)
```
GET /api/reports/kpis?period=today|week|month  ← بطاقات الـ KPIs (إيراد صافٍ، مفوتر،
                                                 مسترد، عدد طلبات،
                                                 متوسط الطلب، عملاء جدد، هامش الربح)
GET /api/reports/sales?from=&to=&group=day|week|month  ← سلسلة زمنية للرسوم البيانية
GET /api/reports/top-items?limit=10            ← الأصناف الأكثر مبيعاً
GET /api/reports/payment-breakdown             ← توزيع طرق الدفع (نقد/شبكة/تحويل)
GET /api/reports/hourly?date=                   ← توزيع الطلبات على ساعات اليوم
GET /api/reports/order-types                    ← توزيع dine-in / takeaway / delivery
GET    /api/reports/reconciliation?from=&to=        ← مطابقة: مفوتر vs محصّل vs مسترد + variance
GET    /api/reports/by-branch                    ← تجميع الطلبات/الإيراد حسب الفرع
GET    /api/reports/cancellations?period=&branch_id= ← البنود الملغاة حسب السبب/الوحدة/الموظف
```

**تقرير الإلغاءات:** يقرأ البنود بحالة `cancelled` ويجمعها ثلاث مرات: حسب `cancel_reason_code` (الاسم من `cancel_reasons` الحالية)، وحسب `production_unit_id` (وحدة الإنتاج المثبتة على البند)، وحسب `cancelled_by` (الموظف الذي ألغى). التاريخ هو `cancelled_at` (أو `created_at` للبنود القديمة)، فإلغاء بند لطلب قديم يظهر في يوم الإلغاء. البند الملغى بدون كود سبب يبقى في التقرير تحت «بدون سبب محدد» حتى تبقى المجاميع كاملة. `value` هو مجموع `line_total` للبنود الملغاة.

**تصفية الفرع:** كل تقارير الطلبات/الدفع (`kpis`, `sales`, `top-items`, `payment-breakdown`, `hourly`, `order-types`) تقبل `branch_id=` اختياريًا؛ تُربط المدفوعات والمرتجعات بالطلب لتصفية نفس الفرع، وفرع لا يتبع `restaurant_id` يرجع `400 validation_error`. لوحة التحكم تعرض قائمة «كل الفروع / فرع» في شريط التقارير.

**تعريف الإيراد:** `revenue` = المدفوعات المحصّلة ناقص المرتجعات المعتمدة (أساس نقدي)، و`invoiced` = مجموع `grand_total` للطلبات غير الملغاة (قد يشمل غير المدفوع). لا تُجمع القيمتان في رقم واحد.

**تنبيهات اللوحة:** تستخدم `GET /api/inventory/alerts` للتنبيهات، و`GET /api/reports/kpis` لبطاقات الأرقام.

### Printing
```
POST   /api/print/jobs                     ← تذكرة مطبخ / إيصال (queued)
GET    /api/print/jobs?status=&type=&station=&from=
GET    /api/print/jobs/:id
PATCH  /api/print/jobs/:id                 ← printing | printed | failed | cancelled (+ last_error / reprint_reason)
POST   /api/print/jobs/:id/retry           ← إعادة مهمة فاشلة (أقل من 5 محاولات)
GET    /api/print/health                   ← failed/queued/printing وعمر أقدم مهمة معلّقة (needs_attention)
```

**الطابور والـ agent:** لا يوجد endpoint للطابور من جهة الـ agent؛ `print-agent/worker.js` يتصل بقاعدة البيانات مباشرة (نفس شبكة الـ API) ويسحب المهام الذرّية بـ`UPDATE ... WHERE status IN ('queued','failed')`، فلا تطبع مهمة مرتين لو شغّلت أكثر من agent. الإخفاق لا يمنع البيع: المهمة تصير `failed` مع `last_error` وتُعاد تلقائيًا بعد `next_attempt_at` بتباعد 10/30/60/120 ثانية (migration 24)، فانقطاع طابعة لدقائق يُشفى وحده بدل أن يستهلك المحاولات الخمس في ثوانٍ. بعد 5 محاولات تبقى `failed` وتظهر في `GET /api/print/health` (الذي يفصل `waiting_retry` — بانتظار إعادة تلقائية — عن `failed` الذي يحتاج تدخلًا)، وإعادة المحاولة اليدوية تُصفّر موعد المحاولة التالية. إلغاء مهمة لم تُطبع بعد يتم بـ`PATCH` بحالة `cancelled`.

### Production units (وحدات الإنتاج)
```
GET    /api/production-units                 ← الوحدات (تُنشأ الافتراضية عند أول طلب للمطعم) ?branch_id=&include_inactive=1
POST   /api/production-units                 ← إضافة (admin / manager)
PATCH  /api/production-units/:id             ← تعديل؛ is_default=true ينقل الافتراضية
DELETE /api/production-units/:id             ← حذف إن لم تُستخدم، وإلا إيقاف (is_active=false)
GET    /api/production-units/resolve?menu_item_id=&branch_id=   ← إلى أي وحدة يذهب صنف
GET    /api/production-units/settings        ← { auto_kitchen_tickets }
PATCH  /api/production-units/settings        ← تشغيل/إيقاف طباعة تذاكر المطبخ تلقائيًا
GET    /api/cancel-reasons                   ← أسباب الإلغاء (تُنشأ الافتراضية عند أول طلب) ?include_inactive=1
POST   /api/cancel-reasons                   ← إضافة سبب (admin / manager)
PATCH  /api/cancel-reasons/:id               ← تعديل الاسم أو «يحتاج مديرًا» أو الإيقاف
GET    /api/orders?unit=<unit_id>            ← طلبات فيها بنود لهذه الوحدة (لشاشة مطبخ/بار)
```

**الفكرة:** وحدة الإنتاج (مطبخ ساخن، بار، حلويات...) لها طابعتها (`printer_key`) وشاشتها (`kds_enabled`) وتذكرتها (`print_enabled`). `branch_id = NULL` تعني أنها تخدم كل الفروع.

**التوجيه** (الدالة `resolve_production_unit` في migration 70): وحدة الصنف ← وحدة تصنيفه ← الوحدة الافتراضية للفرع ← الافتراضية العامة. وحدة معطّلة أو لفرع آخر تُتجاهل ويسقط التوجيه للمستوى التالي. الوحدة **تُثبَّت على بند الطلب** وقت الإدخال (trigger `trg_order_items_production_unit`)، فتغيير التوجيه لاحقًا لا يحرّك طلبًا قائمًا، وكل مسارات الإنشاء (POS، الطلب العام، sync، إضافة بنود) مغطاة.

**التذاكر:** `services/kitchen-tickets.js` يكتب تذكرة طباعة واحدة لكل وحدة داخل نفس transaction الطلب، وكل تذكرة فيها بنود وحدتها فقط. إضافة بنود لطلب قائم تطبع البنود الجديدة فقط بعلامة `is_addition`. **مُعطَّلة افتراضيًا** (`auto_kitchen_tickets`) حتى لا يتغير سلوك مطعم شغّال دون قراره. وحدة الكاشير الافتراضية لا تطبع ولا تظهر على الـ KDS.

**الطابعات:** `PRINT_STATIONS` في الـ agent يقبل مفتاح الوحدة (`kitchen-hot=10.0.0.5:9100`) إلى جانب `kitchen`/`bar`/`cashier`. إن لم يكن مفتاح الوحدة معرّفًا على هذا الـ agent، تُطبع التذكرة على طابعة نوع الوحدة بدل أن تفشل.

**التوافق:** العمود القديم `categories.station` باقٍ ويُزامَن من `station_kind` للوحدة عند الإسناد، فالتقارير ومزامنة المنيو offline لم تتغير. بنود الطلبات القديمة (بلا وحدة) تظهر على الـ KDS بحسب station تصنيفها.

### Monitoring (admin / manager)
```
GET /api/monitoring/overview  ← طباعة فاشلة/متوقفة + ورديات بفرق يتجاوز الحد + موجة أقفال دخول + فواتير مرفوضة/عالقة + ملخص يومي متأخر + أخطاء حديثة
                              ← تعرضه بطاقة «صحة التشغيل» في dashboard.html
GET /api/monitoring/errors    ← آخر 50 خطأ مُتبَّع في الذاكرة
```

### Invoices & ZATCA
```
GET  /api/orders/:id/invoice          ← بيانات الفاتورة + رقمها + QR
POST /api/orders/:id/invoice/issue    ← إصدار (idempotent — مفتاح ثابت لكل طلب)
POST /api/invoices/:id/retry          ← إعادة إرسال لهيئة الزكاة
GET  /api/invoices/:id/qr             ← QR بصيغة TLV/base64
GET  /api/invoices?from=&to=&status=  ← سجل الإرسال والحالات
GET  /api/invoices/:id/deliveries      ← سجل محاولات تسليم الإيصال الإلكتروني
POST /api/invoices/process-retries     ← معالجة إعادة المحاولات المستحقة (limit?)
POST /api/orders/:id/credit-note       ← إشعار دائن (credit note) مرتبط بالفاتورة الأصلية

### Branches (قراءة: كل موظف مسجّل | كتابة: admin / manager)
```
GET   /api/branches                  ← قائمة الفروع النشطة لكل موظف؛ الإدارة ترى المعطّلة أيضًا
POST  /api/branches                  ← إنشاء فرع (admin)
PATCH /api/branches/:id              ← تحديث فرع
```
```

> الإصدار يحدث آليًا عند `paid`؛ الـ endpoint أعلاه لإعادة المحاولة اليدوية فقط، وهو idempotent بمفتاح ثابت لكل طلب فلا ينشئ فاتورة ثانية.

**الإيصال الإلكتروني:** التسليم غير متزامن ولا يمنع الإصدار. المزوّد يُختار بـ`RECEIPT_PROVIDER` (`console` افتراضيًا أو `webhook` مع `RECEIPT_WEBHOOK_URL`، ومهلة `RECEIPT_TIMEOUT_MS`). كل محاولة تُسجَّل في جدول `receipt_deliveries` (migration 23) بحالة `sent`/`mocked`/`failed` مع `last_error`، ونقص رابط الـwebhook يرجع تلقائيًا إلى `console` ويُسجَّل كذلك.

### Offline Sync
```
POST /api/sync/orders          ← دفعة عمليات offline (batch_id + client_uuid، نتيجة لكل عنصر)
GET  /api/sync/catalog?since=  ← الكتالوج كاملًا، أو ما تغيّر منذ `since` فقط
```

**الدفعة (`POST /api/sync/orders`):** الجسم `{ batch_id, orders: [{ client_uuid, table_id?, order_type?, items: [{ menu_item_id, quantity, unit_price, expected_unit_price? }] }] }`، بحد أقصى 20 طلبًا في الدفعة. كل طلب يُطبَّق في معاملة مستقلة، والرد `results` فيه حالة كل عنصر:
- `created` — كُتب الطلب، ومعه `warnings` إن وُجدت.
- `duplicate` — نفس `client_uuid` موجود من قبل (أو نفس `batch_id` أُعيد إرساله) فلا يُنشأ طلب ثانٍ؛ يُعاد `order_id` الأصلي. هذا ما يجعل إعادة إرسال الطابور بعد انقطاع آمنة.
- `conflict` — الطلب نفسه مرفوض (صنف من مطعم آخر، `dine_in` بلا طاولة، `delivery` بلا عنوان) وبقية الدفعة تكمل.

**السعر القديم لا يرفض البيع:** إن أرسل الجهاز `expected_unit_price` مخالفًا لسعر المنيو الحالي، يُحسب البند بالسعر الحالي ويأتي تنبيه `price_mismatch` مع `client_price` و`server_price`، فيعرف الكاشير أن الشاشة كانت قديمة بدل أن يخسر الطلب بعد تقديمه. إيصال الدفعة يُخزَّن في `sync_batches`، فإعادة نفس `batch_id` ترجع نفس النتائج بلا كتابة.

**الكتالوج (`GET /api/sync/catalog`):** بلا `since` يعيد الكتالوج كاملًا (`full: true`)؛ ومعه يعيد فقط الصفوف التي `updated_at >= since` في: `categories`، `items`، `modifier_groups`، `modifiers`، `item_modifier_groups`. الحد شامل (`>=`) قصدًا: صف على الحد بالضبط يُرسل مرتين بدل أن يُفقد، والعميل يحدّث بالسعر بالمُعرّف. المحذوف يصل بـ`is_active: false` فيعرف الجهاز أنه يجب إسقاطه. الرد يحمل `server_time` و`next_since` (يُخزَّن في `localStorage` بمفتاح `rman-catalog-since`)، و`truncated` إن بلغ الجدول سقف 5000 صف. `frontend/js/sync-client.js` يحتفظ بالكتالوج في `rman-catalog-cache` ويطلب الفرق فقط، و`pos.js` يرجع إلى `GET /api/menu` لو فشلت المزامنة.

**طابور الجهاز:** `frontend/js/offline-queue.js` يرسل الدفعة كلها بطلب واحد إلى `POST /api/sync/orders` (حتى 20 عنصرًا) بدل طلب لكل بيع، ويستقبل نتيجة لكل عنصر: المنجز يخرج من الطابور، والمرفوض (`conflict`) يُوقف بـ`failed` مع سببه، وفشل الطلب ككل يُرجع الكل بتأخير متزايد. بعد إنشاء الطلب يدفع كل بيع بمفتاح `client_uuid + '-pay'` (idempotent) ويحرر طاولته.

**«نفدت» لحظيًا (ج10):** `PATCH /api/menu/items/:id/availability` بجسم `{ is_available }` يعمل داخل معاملة مع `FOR UPDATE`، يكتب `menu_item.availability` في سجل التدقيق بالقيمة قبل وبعد، ثم يبث `menu.item.availability` إلى غرفة المطعم في WebSocket. الـ POS يستقبل البث فيحدّث الكاش ويعرض الصنف مشطوبًا مع كلمة «نفدت» بدل إخفائه، ويمنع إضافته. الطلب المباشر لصنف نافد يُرفض `409 item_unavailable`، أما دفعة الـ offline فتُقبل لأن الزبون دفع فعلاً قبل انقطاع الشبكة.

---

## 6. متطلبات التشغيل

### الحد الأدنى للـ Server (Coolify)
| المتطلب | الحد الأدنى | موصى به |
|---------|------------|---------|
| OS | Ubuntu 24.04 | Ubuntu 24.04 LTS |
| RAM | 4 GB + 2 GB swap | 8 GB |
| CPU | 2 vCPU | 4 vCPU |
| Disk | 40 GB SSD | 80 GB NVMe |
| Docker | 27+ | latest (يثبّته Coolify) |

**لماذا 4 GB وليس أقل:** Coolify + Traefik وحدها تستهلك ~0.8–1.2 GB، ومعها PostgreSQL والـ API. الذروة الحقيقية هي **بناء الصورة على نفس السيرفر**؛ لذلك 2 GB swap إلزامية، أو ابنِ الصورة في CI (لا نفعلها الآن — التوفير أولًا).

**التوفير المتحقق من هذه الحزمة:** بلا Redis وبلا حاوية nginx وبقاعدة واحدة يديرها Coolify، الاستهلاك المستقر ≈ **1.5–2 GB** من أصل 4 GB — هامش كافٍ لفرع واحد أو فرعين.

### للتطوير المحلي
- Node.js 24 LTS (نفس نسخة الصورة — لا تخلط 22/24 محليًا)
- PostgreSQL 17 — `docker compose up -d postgres` من جذر المستودع (أو تثبيت محلي مباشر)
- npm 11+

---

## 7. خطوات التثبيت — أول مرة

> **الترتيب المقصود:** C هي الخطة المعتمدة (Coolify). A مرجع قديم لسيرفر بلا Coolify، وB للتطوير المحلي فقط.

### الطريقة A: Docker يدوي (خيار قديم — سيرفر بدون Coolify)

> **غير موصى بها للحالة الحالية.** الخطة المعتمدة هي الطريقة C (Coolify): لا nginx ولا certbot ولا سكربتات نشر. استخدم A فقط لو كان السيرفر لا يستطيع تشغيل Coolify.

الطريقة A تعتمد فقط على `docker-compose.yml` + `.env.example` في جذر المستودع (لا يوجد `deploy.sh` ولا `backup.sh` ولا `deployment/nginx/` — احذفها من أي خطة قديمة)، والـ SSL مسؤولية nginx/certbot خارجيًا لا Traefik.
---

### الطريقة B: تشغيل محلي للتطوير

```bash
# 1. ادخل مجلد الـ backend
cd backend/

# 2. ثبّت الحزم
npm install

# 3. اعمل .env من القالب الوحيد
cp ../.env.example .env
# عدّل DATABASE_URL ليشير لـ PostgreSQL المحلي

# 4. شغّل قاعدة البيانات (خدمة postgres في compose)
cd .. && docker compose up -d postgres && cd backend
# بديل: PostgreSQL مثبّت محليًا — أنشئ قاعدة restaurant ودور restaurant_user

# 5. شغّل الـ Schema والـ Seed
# سكربتات SQL موجودة في مجلد database/ بأعلى المشروع (وليس داخل backend/)
cd ../database/
chmod +x setup.sh
./setup.sh
# أو يدوياً:
psql $DATABASE_URL -f 01_schema.sql
psql $DATABASE_URL -f 02_auth_migration.sql
psql $DATABASE_URL -f 03_staff_migration.sql
psql $DATABASE_URL -f 04_inventory_migration.sql
psql $DATABASE_URL -f 05_seed.sql
psql $DATABASE_URL -f 06_shifts_migration.sql
psql $DATABASE_URL -f 07_payments_refunds.sql
psql $DATABASE_URL -f 08_order_status_log.sql
psql $DATABASE_URL -f 09_invoices_zatca.sql
psql $DATABASE_URL -f 10_modifiers.sql
psql $DATABASE_URL -f 11_splits_discounts.sql
psql $DATABASE_URL -f 12_printing.sql

# 6. شغّل الـ API
cd ../backend
npm run dev

# 7. افتح الواجهة
# افتح frontend/login.html في المتصفح
# أو Swagger: http://localhost:3000/api/docs
```

---

### الطريقة C: Coolify على VPS من مستودع GitHub (الموصى بها — الإعداد الافتراضي)

المبدأ: **المستودع هو مصدر الحقيقة الوحيد**. لا نسخ ملفات بالسكربتات على السيرفر، ولا تعديل يدوي داخل الكونتينر؛ كل تحديث = `git push`، وCoolify يبني وينشر.

**1) تجهيز المستودع (مرة واحدة)**
```bash
# المستودع موجود مسبقًا باسم RMan — لا git init ولا commit تأسيسي جديد
git branch -M main
git remote add origin git@github.com:<owner>/RMan.git
git push -u origin main
```
- المستودع اسمه **`RMan`**، وهو الوحيد الذي نعمل عليه — لا نلمس أي مستودع آخر.
- مستودع **واحد** (monorepo): `backend/` + `frontend/` + `database/` + `deployment/` + `docs/`.
- خاص (private) — فيه منطق الأسعار والصلاحيات.
- يُرفع `Dockerfile` و`docker-compose.yml` في **جذر المستودع** و**`.env.example`** — القالب **الوحيد** للمتغيرات السبعة بلا قيم سرية. لا يُرفع `.env` أبدًا.
- `.dockerignore` يوضع في **جذر المستودع** (سياق البناء هو الجذر، لا `deployment/`): `node_modules`, `.git`, `.env`, `docs`, `print-agent`, `tests`. **لا تستثنِ `database/`** — `migrate.sh` وملفات SQL يجب أن تكون داخل الصورة. وأضف `.gitignore` و`README.md` قصير فيه خطوات النشر.
- حماية `main`: لا دمج بدون PR وCI ناجح (الخطوة 10).

**2) موارد المشروع في Coolify — اثنان فقط**
```
Project: restaurant
├── PostgreSQL (Resource)      ← قاعدة البيانات الوحيدة، يديرها Coolify
└── Application (API)          ← Build Pack: Dockerfile
```
- **قاعدة البيانات مورد مستقل**، لا حاوية داخل compose التطبيق: نسخ احتياطي مجدول وترقية بضغطة، ولا تُفقد البيانات عند إعادة نشر الـ API.
- لا تُنشئ Redis ولا nginx — لا وظيفة لهما في هذه الحزمة (§3).

**3) إنشاء التطبيق**
```
Project → + New Resource
→ Private Repository (GitHub App أو Deploy Key)
→ Build Pack: Dockerfile
→ Branch: main
→ Base Directory: /
→ Dockerfile Location: /Dockerfile
```
- **سياق البناء = جذر المستودع** (لأن Base Directory هو `/`): الـ Dockerfile ينسخ `backend/` و`frontend/` و`database/`، وليس ملفات `deployment/` فقط.
- الصورة متعددة المراحل: مرحلة بناء (`npm ci --omit=dev` من `backend/package-lock.json`) ومرحلة تشغيل `node:24-alpine` بمستخدم غير جذري.
- **صورة التشغيل تحتاج `postgresql-client` (و`bash` أو `sh` صريح في `migrate.sh`)** لأن الـ Pre-deployment Command يُنفَّذ داخل الحاوية بنفس `DATABASE_URL`؛ بدونها تفشل الهجرات في الخطوة 8.
- `HEALTHCHECK` داخل الصورة على `/health` مع `--start-period` كافٍ، إضافة إلى Health Check في Coolify (§7C-13).
- الـ API يخدم `frontend/` من نفس الأصل؛ لا خدمة static منفصلة.

**4) الدومين والـ SSL — لا nginx ولا certbot**
Coolify يشغّل `coolify-proxy` (Traefik) ويتولى الدومين وشهادة Let's Encrypt تلقائيًا، ويحوّل 80 → 443.
- من التطبيق: أضف الدومين `api.restaurant.com` وحدد الـ port الداخلي (3000).
- WebSocket (`/ws`) يمر بنفس الدومين تلقائيًا → العميل يتصل بـ `wss://api.restaurant.com/ws`.
- **لا تستخدم** كونتينر nginx ولا `deploy.sh` ولا cron لتجديد الشهادة.

**5) المتغيرات البيئية**
- تُضبط في Coolify UI (Environment Variables) للتطبيق، لا في أي ملف داخل المستودع.
- `DATABASE_URL` يؤخذ من مورد PostgreSQL: **Internal URL** على الشبكة الداخلية لـ Coolify (لا اسم مضيف عام ولا SSL خارجي).
- المتغيرات المطلوبة: `DATABASE_URL`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `RESTAURANT_ID`, `NODE_ENV=production`, `TZ=Asia/Riyadh`, `PORT=3000`.
- الإيصال الإلكتروني (اختياري): `RECEIPT_PROVIDER=console|webhook`, `RECEIPT_WEBHOOK_URL`, `RECEIPT_TIMEOUT_MS` (افتراضي 5000).
- متغيرات اختيارية: `REFUND_CASHIER_LIMIT` (سقف مرتجع الكاشير، افتراضي 200)، `DISCOUNT_CASHIER_LIMIT` (سقف خصم الكاشير، افتراضي 100)، `CASH_PAYOUT_CASHIER_LIMIT` (سقف المصروف من الدرج للكاشير، افتراضي 200)، `API_RATE_LIMIT_MAX` (افتراضي 300/15د)، `LOGIN_RATE_LIMIT_MAX` (افتراضي 30/15د). لا تُغيّرها في الإنتاج بلا سبب.
- `POSTGRES_PASSWORD` يعيش داخل مورد PostgreSQL نفسه ولا يُمرَّر للتطبيق منفصلًا.
- `.env.example` يطابق هذه السبعة بالاسم فقط (بلا أسرار)، ويُستخدم محليًا وفي الطريقة A.
- لا متغيرات Redis إطلاقًا — Redis غير مستخدم (§3).

**6) التخزين الدائم**
- الـ API **stateless**: لا volume له، ولا volume لقاعدة البيانات (المورد يديره Coolify).
- volume واحد اختياري للأرشيف المحلي للنسخ إن لم ترفعها إلى R2 مباشرة.

**7) النشر التلقائي عند الدفع**
```
Application → Advanced → Deployment → Auto deploy: Deploy on push (webhooks)
```
- اختياري: **Watch Paths** (`backend/**`, `frontend/**`, `database/**`, `deployment/**`) حتى لا يُطلق نشرًا بسبب تعديل `docs/` فقط.
- لا تنسخ webhook يدويًا عند استخدام GitHub App.

**8) الهجرات (migrations) على النشر**
- `database/migrate.sh` يُشغَّل كـ **Pre-deployment Command** في Coolify، لا يدويًا.
- يجب أن يكون idempotent (يفحص وجود الجدول/الهجرة) ومحميًا بـ `pg_advisory_lock` حتى لا يتعارض تشغيلان.
- لا تشغّل `05_seed.sql` في production؛ بيانات الدخول التجريبية تُغيَّر قبل الإطلاق (§14).

**9) النسخ الاحتياطي**
- **Scheduled Backup** من مورد PostgreSQL في Coolify: يوميًا 2 صباحًا إلى R2/S3 خارج السيرفر.
- نسخة على نفس VPS فقط ليست نسخة احتياطية (§11)؛ وجرّب الاستعادة شهريًا.

**10) جودة التحديثات (CI قبل النشر)**
- `.github/workflows/ci.yml`: على كل PR وpush إلى `main` ثبّت **Node 24** (`actions/setup-node`) ثم `npm ci` + `npm test` + `npm run lint` في `backend/`.
- عند النجاح، Coolify ينشر من `main`؛ عند الفشل لا شيء يُنشر.

**11) قيد النسخة الواحدة (مهم)**
- WebSocket والغرف داخل ذاكرة العملية → **`replicas=1`** في Coolify. لا ترفع العدد قبل إضافة Redis pub/sub، وإلا انقسمت الغرف على العملاء.
- التوسع الأفقي = Redis + adapter + قرار واعٍ بتكلفته؛ غير مطلوب الآن.

**12) التحديث والرجوع**
```bash
# تحديث (من جهازك)
git push origin main        # → Coolify يبني وينشر تلقائيًا
```
- **الرجوع:** Redeploy لأي Deployment سابق ناجح من نفس الصفحة (Coolify يحتفظ بالـ images)، أو `git revert` ثم push.
- لا تستخدم `git push --force` على `main` — يكسر تاريخ الـ deployments.

**13) Healthcheck**
- `GET /health` يرجع `200` مع حالة DB؛ اضبطه كـ Health Check في Coolify ليُعاد تشغيل الكونتينر عند التوقف.
- لا تفحص Redis — غير موجود.

**مقارنة سريعة:**

| | الطريقة A (Docker يدوي) | الطريقة C (Coolify) |
|---|---|---|
| مصدر النشر | `scp` + `docker compose` | `git push` |
| SSL | certbot/nginx | Traefik تلقائي |
| قاعدة البيانات | حاوية compose + volume | مورد Coolify + نسخ مجدول |
| الرجوع | إعادة تشغيل صورة سابقة | Redeploy سابق |
| تحديث الكود | نسخ ملفات | build من commit موثق |

---

## 8. بيانات الدخول التجريبية

| الدور | الجوال | كلمة السر / PIN |
|-------|--------|----------------|
| Admin | 0501111111 | Admin@1234 |
| Manager | 0502222222 | Admin@1234 |
| Cashier | 0503333333 | 123456 |
| Waiter | 0504444444 | 123456 |
| Chef | 0506666666 | 123456 |
| Driver | 0505555555 | 123456 |

**RESTAURANT_ID:** `a0000000-0000-0000-0000-000000000001`

---

## 9. الـ Real-Time — كيف يعمل

```
الكاشير يضغط "تأكيد الطلب"
        ↓
  POST /api/orders (REST)
        ↓
  قاعدة البيانات تحفظ الطلب
        ↓
  broadcastToRoom(`restaurant:<id>`, { type: 'order:new', ... })
        ↓
  WebSocket Server يبثّ لكل اتصالات المطعم نفسه
        ↓
  شاشة المطبخ تعرض الطلب فوراً 🔔
```

**لما الشيف أو السائق يغيّر الحالة:** `PATCH /api/orders/:id/status` يبثّ `order:confirmed` عند الاعتماد، وتعيين السائق وتغيير حالة التوصيل يبثّان `delivery.updated`، فتُحدَّث شاشة الكاشير والسائق فورًا بدل انتظار polling كل 60 ثانية (الذي بقي كشبكة أمان).

### WebSocket — ما هو منفّذ فعليًا

```
ws(s)://<host>/ws                 ← التوكن في الـsubprotocol: ["rman.v1", "bearer.<JWT>"]
ws(s)://<host>/ws?token=<JWT>     ← توافق خلفي للعملاء الأقدم

الغرفة تُشتق من التوكن: restaurant:<restaurant_id>

البث الحالي:
  order:new        ← POST /api/orders (بعد COMMIT)
  order:confirmed  ← تغيير الحالة إلى confirmed
  order:payment    ← تسجيل دفعة على الطلب
  delivery.updated ← تعيين سائق أو تغيير حالة توصيل (action: assigned | status)
```

**نقل التوكن:** المتصفح لا يستطيع وضع هيدر على مصافحة WebSocket، ووضع الـJWT في الـURL يُسجّله في لوجات البروكسي وتاريخ المتصفح. لذلك `kds.js` و`driver.js` و`dashboard.js` يرسلونه كـsubprotocol، والسيرفر يقرأ `sec-websocket-protocol` ويعود للـquery فقط للعملاء الأقدم. حروف JWT صالحة داخل رمز بروتوكول.

**غير منفّذ حاليًا:** رسالة `subscribe`، غرف `kitchen`/`pos`/`manager`/`delivery` منفصلة، وأحداث `print:*`، `invoice:*`، `sync:conflict`، `inventory:alert`.
العميل الحالي (`frontend/js/kds.js`) يعيد تحميل `/api/orders` عند أي رسالة، ويعيد الاتصال بعد 3 ثوانٍ، ويحوّل إلى login عند الإغلاق بالرمز `4401`.

---

## 10. الأمان

| الميزة | التفاصيل |
|--------|---------|
| JWT + Refresh Token Rotation | الـ refresh token يتجدد مع كل استخدام — لو اتسرق يُكتشف، والموظف المعطّل لا يستطيع تجديد الجلسة |
| Brute Force Protection | بعد 5 محاولات فاشلة → حجب 15 دقيقة لكل موظف (`failed_login_attempts` + `locked_until`)، مع حد إضافي 30 محاولة/15 دقيقة لكل مضيف |
| سر JWT في الإنتاج | الإقلاع يفشل بـ`NODE_ENV=production` بلا `JWT_SECRET`؛ لا سر افتراضي في الإنتاج |
| Role-Based Access Control | كل endpoint له قائمة أدوار مسموحة |
| Zod Validation | كل input يتحقق قبل ما يوصل للـ DB |
| Rate Limiting (داخل Node) | `express-rate-limit`: 5 طلبات/دقيقة للـ login، 30 للـ API — لا nginx |
| HTTPS إجباري | Traefik من Coolify يحوّل 80 → 443 بشهادة تلقائية |
| Security Headers | `helmet`: HSTS, CSP, X-Frame-Options, nosniff |
| Internal Networks | PostgreSQL مورد Coolify على شبكة داخلية بلا منفذ عام؛ لا Redis |
| أصل واحد (same-origin) | الواجهات يخدمها نفس Express → لا CORS مفتوح ولا `Access-Control-Allow-Origin: *` |
| Non-Root Docker User | الـ API بيشتغل بمستخدم محدود الصلاحيات |
| Double Approval للمرتجع | مرتجع فوق الحد يتطلب `manager`، ويُسجَّل من طلبه ومن وافقه |
| Idempotency على المال | الدفع/المرتجع بمفتاح حاجز + TTL 24 ساعة (48 للـ offline) لمنع الخصم المزدوج |
| أسرار ZATCA | شهادة CSID والمفاتيح في env/secret store — لا في قاعدة البيانات ولا في المستودع |
| Print-agent Token | توكن خاص بكل جهاز بصلاحية الطباعة فقط، قابل للإبطال من لوحة المدير |
| لا تخزين بيانات البطاقة | النظام لا يخزّن PAN/CVV؛ الدفع بالبطاقة عبر طرفية أو بوابة فقط (PCI scope) |
| الاحتفاظ ببيانات العملاء | الجوال/العنوان للطلبات فقط، مع سياسة حذف وتجهيل (PDPL) |

---

## 11. النسخ الاحتياطي

**الأساس (Coolify):** Scheduled Backup على مورد PostgreSQL — يوميًا الساعة 2 صباحًا، مع رفع النسخة إلى **R2/S3 خارج السيرفر**. تُعدّ مرة واحدة من واجهة المورد، ولا تحتاج cron ولا سكربتًا على السيرفر.
- نسخة على نفس VPS فقط ليست نسخة احتياطية.
- احتفظ بـ 30 نسخة يومية + أرشيف شهري طويل الأمد.

**الطريقة A فقط (سيرفر بدون Coolify):** لا يوجد سكربت نسخ في المستودع — نفّذ `pg_dump` من حاوية القاعدة إلى مسار خارج السيرفر، ثم ارفعه إلى R2/S3.

**استثناء نظامي:** الفواتير الضريبية (حقول الفاتورة في `orders` + `invoice_submissions`) والمرتجعات تحتاج احتفاظًا طويلًا (6 سنوات في السعودية)، فلا تُترك لدورة الحذف 30 يومًا. أرشِف تصديرًا شهريًا لها إلى تخزين منفصل قبل الحذف، ووثّق مكان الأرشيف.

**اختبار الاستعادة:** نسخة لم تُجرَّب استعادتها لا تُعتبر نسخة — جرّب استعادة على قاعدة مؤقتة شهريًا وسجّل الزمن الناتج. الأمر جاهز: `deployment/restore-check.sh` يستعيد الـ dump في قاعدة جديدة، يقارن **عدد الصفوف ومجموع العمود المالي** في الجداول العشرة الأساسية (orders, order_items, payments, refunds, order_discounts, discounts, shifts, invoice_submissions, print_jobs, schema_migrations)، ويحذف قاعدة التحقق. `exit 0` نجاح، `1` فرق، `2` فشل استعادة، `64` خطأ استخدام. الإجراء الكامل وسجل التجربة في `deployment/RESTORE.md`؛ جرِّبه مع `--capture` قبل الاستعادة حتى لا يُحسب أي طلب جديد كفرق.

---

## 12. الأوامر اليومية

### على Coolify (الطريقة C — الافتراضية)
```bash
git push origin main     # نشر تلقائي بعد نجاح CI
```
- **اللوجات:** Coolify → Application → Logs / Deployments (commit hash)
- **الطرفية:** Coolify → Application → Terminal
- **قاعدة البيانات:** Coolify → PostgreSQL → Terminal
- **النسخ الاحتياطي:** Coolify → PostgreSQL → Backups (مجدول) — لا cron يدوي
- **الهجرات:** تلقائيًا كـ Pre-deployment Command؛ لا تشغّلها يدويًا
- **الرجوع:** Application → Deployments → Redeploy

### فحوص سريعة (من أي جهاز)
```bash
curl -s https://api.restaurant.com/health
```

```bash
# تقرير فروقات الوردية (مطابقة الدرج)
curl -s -H "Authorization: Bearer $TOKEN" \
  "https://api.restaurant.com/api/shifts/report/differences?period=today"

# مهام طباعة فاشلة تحتاج تدخلًا
curl -s -H "Authorization: Bearer $TOKEN" \
  "https://api.restaurant.com/api/print/jobs?status=failed"
```

### الطريقة A أو التطوير المحلي فقط
```bash
docker compose ps
docker compose logs -f api
docker compose exec postgres psql -U restaurant_user -d restaurant
docker compose up -d --build   # تحديث بعد سحب الكود (لا يوجد deploy.sh في المستودع)
```

### الاختبارات

Jest يعمل على **PostgreSQL حقيقي** لا على محاكاة: قاعدة مهاجرة ومُغذّاة (seed) عبر `DATABASE_URL`، ويُفشل `tests/global-setup.js` الجلسة إن تعذّر الاتصال.

```bash
# 1) قاعدة محلية مهاجرة + seed مرة واحدة
DATABASE_URL=postgres://restaurant_user:local_dev_password@127.0.0.1:5432/restaurant \
  sh database/migrate.sh --with-seed

# 2) التشغيل (setup-env.js يفترض نفس DATABASE_URL ويكسر حدود rate limit للاختبار)
cd backend && npm test
cd backend && npm run test:cov
```

المصفوفة الأمنية في `tests/authorization-matrix.test.js`: كل مسار محمي × (بلا توكن + الأدوار الستة)، ومطعم ثانٍ يحاول قراءة وتعديل بيانات الأول (طلبات، مدفوعات، مرتجعات، طباعة، طاولات، أصناف)، وسقوف المرتجع وفصل المهام. و`tests/frontend-syntax.test.js` يمرّر كل سكربتات `frontend/js` و`print-agent` على محلل JS ويفشل على أي `onclick` أو `<script>` مضمّن يحجبه CSP، فأي خطأ صياغة في الواجهة يُفشل `npm test` قبل الإنتاج. الاختبارات تعمل على قاعدة فيها بيانات من تشغيلات سابقة لأن `global-setup.js` يفرّغ جداول الطلبات قبل الجلسة.

---

## 13. هيكل الملفات الكامل

> الشجرة أدناه مطابقة للمستودع كما هو الآن (2026-12-01). ما لم يُنفَّذ بعد مذكور صراحةً كـ «غير منفّذ» في §2.1.

```
RMan/
│
├── backend/
│   ├── package.json                ← engines.node: 24 + سكربتات dev/start/test/lint
│   ├── package-lock.json           ← إلزامي: npm ci في الصورة وCI
│   ├── eslint.config.js
│   ├── jest.config.js
│   ├── scripts/
│   │   └── create-admin.js         ← إنشاء أول مدير
│   ├── src/
│   │   ├── index.js                ← نقطة الدخول (HTTP + WebSocket على نفس الـ port)
│   │   ├── app.js                  ← helmet/CSP، rate limit، /health، تركيب الـ routes، express.static
│   │   ├── controllers/            ← 16 ملفًا
│   │   │   ├── auth.js
│   │   │   ├── customers.js
│   │   │   ├── dashboard.js
│   │   │   ├── delivery.js
│   │   │   ├── discounts.js
│   │   │   ├── inventory.js
│   │   │   ├── menu.js
│   │   │   ├── modifiers.js
│   │   │   ├── orders.js
│   │   │   ├── payments.js
│   │   │   ├── print.js
│   │   │   ├── reports.js
│   │   │   ├── shifts.js
│   │   │   ├── splits.js
│   │   │   ├── staff.js
│   │   │   └── tables.js
│   │   ├── routes/                 ← 16 ملفًا بنفس الأسماء أعلاه، تُركَّب في app.js
│   │   ├── schemas/
│   │   │   ├── index.js
│   │   │   ├── auth-login.js
│   │   │   ├── modifier-group-create.js
│   │   │   ├── modifier-option-create.js
│   │   │   ├── order-create.js
│   │   │   ├── order-status.js
│   │   │   ├── payment-create.js
│   │   │   └── refund-create.js
│   │   ├── services/
│   │   │   └── auth-session.js     ← إصدار/تدوير refresh token وكشف إعادة الاستخدام
│   │   ├── middleware/
│   │   │   ├── auth.js             ← JWT + Role guards
│   │   │   └── validate.js         ← Zod
│   │   ├── ws/
│   │   │   └── server.js           ← غرفة واحدة لكل مطعم + auth + broadcast
│   │   ├── db/
│   │   │   └── pool.js
│   │   └── docs/
│   │       ├── openapi.yaml
│   │       └── swagger.js
│   └── tests/                      ← Jest (مسطّحة، لا unit/ ولا integration/)
│       ├── setup-env.js
│       ├── global-setup.js
│       ├── smoke.test.js
│       ├── orders.test.js
│       ├── payments.test.js
│       ├── inventory.test.js
│       ├── discounts.test.js
│       ├── splits.test.js
│       ├── print.test.js
│       ├── offline-queue.test.js
│       └── offline-replay.test.js
│
├── frontend/
│   ├── login.html · pos.html · kds.html · dashboard.html
│   ├── driver.html · menu-admin.html · api-docs.html
│   └── js/
│       ├── login.js · pos.js · kds.js · dashboard.js
│       ├── driver.js · menu-admin.js · api-docs.js
│       └── offline-queue.js        ← الطابور في localStorage
│
├── tests/                          ← سكربتات .mjs لا تُشغّلها Jest ولا CI
│   ├── auth.test.mjs
│   ├── order-cycle.test.mjs
│   └── splits-discounts.test.mjs
│
├── database/                       ← SQL بالترتيب (45 جدولًا)
│   ├── 01_schema.sql
│   ├── 02_auth_migration.sql
│   ├── 03_staff_migration.sql
│   ├── 04_inventory_migration.sql
│   ├── 05_seed.sql                 ← لا يُطبَّق إلا بـ --with-seed
│   ├── 06_shifts_migration.sql
│   ├── 07_payments_refunds.sql
│   ├── 08_order_status_log.sql
│   ├── 09_invoices_zatca.sql       ← الجداول فقط؛ لا كود يستخدمها بعد
│   ├── 10_modifiers.sql
│   ├── 11_splits_discounts.sql
│   ├── 12_printing.sql
│   ├── 13_inventory_idempotency.sql
│   ├── 14_modifiers_seed.sql
│   ├── setup.sh
│   └── migrate.sh
│
├── print-agent/
│   ├── worker.js                   ← polling لـ print_jobs ثم طباعة فعلية
│   ├── escpos.js                   ← بناء ESC/POS (تذكرة/فاتورة/إشعار دائن/تقرير وردية)
│   ├── transport.js                ← unconfigured | console | file | tcp + توجيه المحطات
│   ├── package.json + package-lock.json ← اعتماد pg فقط (خدمة مستقلة عن صورة الـ API)
│   └── README.md                   ← تشغيل الوكيل وتكوين النقل والمحطات
│
├── .github/workflows/ci.yml        ← npm ci + migrate --with-seed + lint + test
├── Dockerfile                      ← الصورة التي يشير إليها README (الجذر)
├── docker-compose.yml
├── deployment/
│   ├── Dockerfile                  ← نسخة بديلة من الصورة
│   ├── docker-compose.yml
│   └── .env.example
└── docs/PROJECT_GUIDE.md
```

> **غير موجود في المستودع** رغم ذكره في نسخ سابقة من هذا الدليل: `deployment/deploy.sh`، `deployment/backup.sh`، `deployment/nginx/`، `deployment/postgres/`، `print-agent/agent.js`، `print-agent/config.json`، `frontend/js/vendor/`، `src/ws/client.js`. (`services/tax.js`، `services/zatca.js`، `controllers/invoices.js` موجودة الآن.)

---

## 14. Checklist قبل الإطلاق

**الأمان:**
- [ ] تغيير كلمات سر الموظفين التجريبية في قاعدة البيانات (`05_seed.sql` أو من `menu-admin`/الإعدادات) — لا توجد كلمات سر في `.env`
- [ ] شهادة SSL حقيقية من Let's Encrypt (Traefik في Coolify — تلقائي)
- [ ] تغيير بيانات الدخول التجريبية في `05_seed.sql`

**الإعداد:**
- [ ] تعيين `RESTAURANT_ID` الصحيح
- [ ] ضبط نسبة الضريبة في جدول `restaurants`
- [ ] إضافة أصناف المنيو الحقيقية عبر `menu-admin.html`
- [ ] إضافة بيانات الموظفين الحقيقية

**الـ Infrastructure:**
- [ ] تفعيل Scheduled Backup لمورد PostgreSQL في Coolify + نسخة خارج السيرفر (R2/S3)
- [ ] تأكيد `replicas=1` للـ API (WebSocket داخل العملية)
- [ ] تأكيد أن الهجرات تعمل كـ Pre-deployment Command (`migrate.sh` + `pg_advisory_lock`)
- [ ] فتح ports 80 و 443 فقط في الـ firewall
- [ ] ضبط DNS للدومين
- [ ] اختبار الـ health check: `curl https://api.restaurant.com/health`

**الاختبار:**
- [ ] تشغيل `npm test` وكل الـ tests تعدي
- [ ] اختبار دورة كاملة: login → طلب → مطبخ → دفع
- [ ] اختبار WebSocket بين POS وKDS
- [ ] اختبار دورة ديليفري: طلب → تعيين سائق → out_for_delivery → delivered → paid
- [ ] اختبار دورة وردية: فتح بنقد افتتاحي → مبيعات نقدية → إغلاق بنقد معدود → مراجعة الفرق → اعتماد
- [ ] ضريبة: فاتورة شاملة/غير شاملة + تقريب على مستوى البند يطابق الإجمالي
- [ ] ZATCA: Sandbox → Simulation → Production، والشهادة في env
- [ ] ترقيم: فاتورتان متزامنتان تحصلان على رقمين متتاليين بلا فجوة
- [ ] مرتجع نقدي بعد إغلاق وردية → يظهر في وردية جديدة ولا يعدّل المغلقة
- [ ] Idempotency: إعادة POST الدفع بنفس المفتاح لا تخصم مرتين
- [ ] تقسيم/دمج/نقل: فاتورة 3 أجزاء + دمج + نقل طاولة بلا فرق مالي
- [ ] خصومات: تجاوز سقف الكاشير يتطلب موافقة مدير
- [ ] مرتجع: كاشير فوق `REFUND_CASHIER_LIMIT` يُرفض، ومنشئ المرتجع لا يعتمده (`authorization-matrix.test.js`)
- [ ] إضافات: صنف بمجموعة إلزامية لا يُضاف بدون اختيار
- [ ] طباعة: انقطاع الطابعة لا يمنع البيع، والمهمة تُعاد تلقائيًا
- [ ] offline: بيع 10 طلبات بلا إنترنت ثم مزامنة بلا تكرار ولا تعارض صامت
- [ ] عزل الفروع: مستخدم فرع أ لا يرى أو يعدّل بيانات فرع ب

---

## 15. التطوير المستقبلي (Road Map)

| الميزة | الأولوية |
|--------|---------|
| تطبيق عميل (QR + طلب ذاتي) | عالية |
| نظام الحجوزات | عالية |
| تقارير مالية تفصيلية (PDF) | متوسطة |
| برنامج ولاء متقدم (مستويات، عروض، حملات) — النقاط الأساسية موجودة فعلاً في جدول `customers` | متوسطة |
| تكامل مع بوابات الدفع (Moyassar/Hyperpay) | متوسطة |
| تطبيق جوال للموظفين | منخفضة |
| AI لتوقع المخزون وأوقات الذروة | منخفضة |

> التوسعات المعتمدة في §16 (المدفوعات والمرتجعات، الضريبة، ZATCA، ترقيم الفواتير، سجل الحالات، Idempotency، الإضافات، التقسيم/الدمج، الخصومات، الطباعة، OFFLINE، تعدد الفروع) **خرجت من هذه القائمة** لأنها صارت تصميمًا معتمدًا وجزءًا من نطاق النسخة القادمة.

---

## 16. التوسعات المعتمدة — تفاصيل التصميم

هذا القسم يوثّق 12 توسعة اعتُمدت بعد مراجعة الدليل. هي **تصميم معتمد** وليست أفكارًا في §15، ولم يُكتب لها كود بعد: القسم هو العقد الذي يجب أن يتبعه التنفيذ، ومصدر الحقيقة لأي سؤال «كيف يجب أن يتصرف النظام؟». تضيف 15 جدولًا (المجموع 46 — §16.13)، ووحدات backend جديدة، وخدمة طباعة محلية (§13).

### 16.0 المبادئ الحاكمة

- **المال لا يُحذف ولا يُعدّل بعد التسجيل:** كل تصحيح بقيد عكسي جديد (مرتجع، إشعار دائن، تسوية وردية).
- **كل عملية مالية منسوبة:** مفتاح حاجز + وردية + موظف + وقت، بلا استثناء.
- **snapshot لا إعادة حساب:** السعر والضريبة والخصم واسم الصنف تُخزَّن وقت البيع، ولا تُقرأ من الماستر لاحقًا.
- **append-only:** الفواتير والمرتجعات وسجل الحالات لا تُحدَّث ولا تُحذف.
- **كل ما يعتمد على الشبكة له بديل محلي موثّق:** بيع نقدي offline، وطابور طباعة.

---

### 16.1 المدفوعات والمرتجعات

**`payments` — كل دفعة محصّلة:**

| العمود | يخزّن |
|--------|-------|
| `id` / `restaurant_id` / `order_id` | المعرّفات |
| `shift_id` | الوردية التي حُصّلت فيها |
| `method` | `cash` \| `card` \| `transfer` \| `wallet` \| `online` |
| `amount` / `tip_amount` | المبلغ وزيادة الإكرامية |
| `idempotency_key` | مفتاح الدفعة (Unique مع `restaurant_id`) |
| `status` | `captured` \| `partially_refunded` \| `refunded` |
| `received_by` / `created_at` | من استلم ومتى |

**`refunds` — المرتجع وإلغاء الدفع:**

| العمود | يخزّن |
|--------|-------|
| `id` / `order_id` / `payment_id` | المعرّفات (قابل للربط بأكثر من دفعة) |
| `amount` / `refund_method` | المبلغ وطريقة الإرجاع (`cash` \| `card` \| `original`) |
| `reason_code` | `wrong_order` \| `quality` \| `customer_cancel` \| `duplicate` \| `other` |
| `notes` | تفصيل مطلوب مع `other` |
| `requested_by` / `approved_by` | الفصل بين الطلب والاعتماد |
| `shift_id` / `created_at` / `approved_at` | الوردية والتوقيت |
| `status` | `pending` \| `approved` \| `rejected` |
| `restock` | هل تُرجَع الخامات للمخزون |

**القواعد:**
- مجموع `payments` المصحّحة لا يتجاوز `grand_total`، والطلب `paid` فقط عند التطابق الكامل.
- المرتجع ≤ (المبلغ المحصّل − المرتجعات السابقة)، ولا مرتجع على دفعة `pending`.
- مرتجع يتجاوز حدًّا (مثلًا 100 ريال أو 10% من الفاتورة) → `pending` حتى يعتمده `manager`.
- المرتجع النقدي يُنقص `expected_cash` في ورديته، ويظهر في `GET /api/shifts/report/differences`.
- `restock = true` يعيد الخصم إلى المخزون بحركة `refund_in` في `inventory_transactions`.
- لا تعديل بعد `approved`: التصحيح بمرتجع مقابل (reversal) بسبب `correction`.

**حالات حدّية يجب أن يعالجها التنفيذ:**
- مرتجع بعد إغلاق الوردية → قيد في وردية مفتوحة جديدة مع `original_shift_id`، ولا مساس بالوردية المغلقة.
- دفع جزئي ثم إلغاء الطلب → مرتجع لكل دفعة، أو دفعة واحدة بمجموعها مع `payment_id = null` وسبب `customer_cancel`.
- مرتجع بطاقة → `refund_method = card` مع مرجع العملية من الطرفية؛ النظام لا يخزّن بيانات البطاقة.

**معيار قبول:** فاتورة 120 ريالًا، دفع 100 نقدًا ثم 20 بطاقة، مرتجع 30 نقدًا ← `payment_status = partially_refunded`، الوردية تُظهر −30 في النقد، ولا يتغيّر إجمالي الفاتورة الأصلية.

---

### 16.2 سجل حالات الطلب (`order_status_log`)

| العمود | يخزّن |
|--------|-------|
| `id` / `order_id` | المعرّفات |
| `from_status` / `to_status` | الانتقال |
| `changed_by` / `role_at_time` | من غيّر ودوره وقتها |
| `source` | `pos` \| `kds` \| `driver` \| `system` \| `offline_sync` |
| `note` / `created_at` | سبب أو ملاحظة |

**القواعد:**
- يُكتب في **نفس transaction** التي تغيّر حالة الطلب؛ لا حالة بلا سطر.
- فهرس `(order_id, created_at)`، ولا `UPDATE`/`DELETE` إطلاقًا.
- منه تُحسب: زمن التحضير = `ready` − `confirmed`، وزمن التسليم = `delivered` − `out_for_delivery`، ونسبة الإلغاء.
- التأخير يُقاس على الوقت الأصلي للطلب لا على وقت المزامنة، حتى لا تُخفي إعادة الطباعة أو تعديل الملاحظات الحقيقة.

### 16.2.1 حالة كل بند (`order_items.status`)

الطلب يبقى بحالته الإجمالية، ولكل بند حالته: `pending → preparing → ready → served`، وأي حالة → `cancelled`. البار ينهي مشروباته والطلب ما زال `preparing` في المطبخ.

- أوقات البند: `preparing_at` / `ready_at` / `served_at`، وعند الإلغاء `cancelled_at` + `cancelled_by` + `cancel_reason` + `cancel_scope` (`item` أو `order`).
- كل تغيير يُكتب في `order_item_status_log` بنفس transaction، والسجل append-only.
- استثناء واحد: مسح بيانات الديمو يرفع الحماية داخل معاملته فقط (`SET LOCAL rman.allow_log_purge = 'on'`) ليحذف سجلات الطلبات التي يمسحها مع بنودها. أي مسار آخر لا يستطيع تعديل السجل أو حذفه.
- الشاشة تُظهر لكل بند زرّه وشارته، وكل وحدة لها عدّاد «جاهز ٢ من ٣» وزر «تم الكل».
- **الإلغاء:** بند (`cancel_scope = item`) لا يغيّر حالة الطلب. إلغاء الطلب يغلق بنوده المتبقية بـ`cancel_scope = order`.
- **أسباب الإلغاء:** جدول `cancel_reasons` لكل مطعم (كود ثابت + اسم ar/en + `requires_manager` + `default_mode`)، وخمسة أسباب افتراضية تُضاف عند أول طلب. الإلغاء يقبل `reason_code`، والخادم يرفضه (400) إن لم يكن سببًا فعّالًا، و(403 `manager_required`) إن كان يحتاج مديرًا والدور دونه. الكود يُحفظ في `order_items.cancel_reason_code` بجانب الملاحظة الحرة، والشيف يختاره من قائمة في شاشة المطبخ، والمدير يديره من صفحة «إعدادات التشغيل».
- إجمالي الطلب يستثني البنود الملغاة تلقائيًا (`recalc_order_total`)، والفاتورة المصدرة سابقًا لا تتغير.
- تقرير أداء المطبخ يستخدم `order_items.ready_at`، ويرجع لوقت الطلب للبيانات الأقدم. الإلغاء ممنوع بعد الدفع (يبقى مسار المرتجع).

**قرارات التصميم لحالة البند:**

| القرار | التفصيل |
|--------|---------|
| حالة مستقلة لكل بند | الانتقال يُكتب على البند لا على الطلب، فلا ينتظر البار انتهاء المطبخ |
| سجل مستقل append-only | `order_item_status_log` يُكتب في نفس معاملة التغيير، ولا تعديل ولا حذف |
| الحالة لا ترفع حالة الطلب | حالات البنود **لا تغيّر** `orders.status` تلقائيًا؛ حالة الطلب فعل صريح من المستخدم، والبنود تُغذّي تجميع الوحدة فقط (`units` / `all_ready` على شاشة المطبخ) |
| الإلغاء قرار مخزون | إلغاء بند أو طلب بعد التأكيد يحتاج `disposition` صريحًا: `return` أو `waste`، وإلا `400 disposition_required`. قبل التأكيد يبقى `keep` صالحًا |
| الهدر معلوماتي | صف `cancel_waste` يحمل `qty_change = 0` والكمية في `informational_qty`، فمجموع حركات الطلب يساوي تغيّر المخزون دائمًا |
| الاختيار المسبق | `cancel_reasons.default_mode` (`return` / `waste` / NULL) يختار مسبقًا في نافذة الإلغاء فقط؛ الخادم يبقى يطلب النمط صريحًا |
| لا إلغاء بند في POS | شاشة الكاشير لا تلغي بنودًا بعد؛ الإلغاء من شاشة المطبخ أو الـAPI |

**الانتقالات المسموحة لحالة البند:**

| من | إلى المسموح | إلى المرفوض |
|----|-------------|-------------|
| `pending` | `preparing`، `ready` | `served`، `cancelled` (من مسار الحالة) |
| `preparing` | `ready` | `pending`، `served` |
| `ready` | `served`، `preparing` (استرجاع) | `pending` |
| `served` | `preparing` (استرجاع) | `pending`، `ready` |
| `cancelled` | — | كل الحالات |

**الرفع إلى حالة الطلب:** لا يوجد. جدول الانتقالات أعلاه يخص البنود وحدها؛ حالة الطلب تنتقل بفعل صريح (`PATCH /api/orders/:id/status`) وفق تسلسل الطلب في §5، ولا يغيّرها أي تغيير على بند.

**معيار قبول:** دورة طلب كاملة تُنتج 5–7 أسطر بالتسلسل الصحيح، وسطر offline يحمل `source = offline_sync` ووقت الجهاز الأصلي.

---

### 16.3 المفاتيح الحاجزة (`idempotency_keys`)

| العمود | يخزّن |
|--------|-------|
| `scope` | `orders.create` \| `orders.pay` \| `refunds.create` \| `sync.orders` |
| `key` / `request_hash` | المفتاح من العميل + بصمة الطلب |
| `response_status` / `response_body` / `resource_id` | الاستجابة الأصلية |
| `created_at` / `expires_at` | العمر (24 ساعة، 48 للـ offline) |

**القواعد:**
- `Idempotency-Key` إلزامي على `POST /api/orders/:id/payments` و`POST .../refund`، ومستحسن على إنشاء الطلب.
- نفس المفتاح + نفس البصمة → نفس الاستجابة السابقة + هيدر `Idempotent-Replay: true`.
- نفس المفتاح + بصمة مختلفة → `409 IDEMPOTENCY_CONFLICT`.
- تنظيف يومي بعد `expires_at`؛ وحفظ المفتاح لا يمنع تسجيل الدفعة في السجل.

**معيار قبول:** إرسال نفس الدفع مرتين متتاليتين (شبكة ضعيفة/مهلة) ينتج دفعة واحدة و`200` في الثانية.

---

### 16.4 الضريبة والرسوم والتقريب

**snapshot على `orders`:** `tax_mode` (`inclusive` \| `exclusive`)، `tax_rate`، `subtotal`، `discount_total`، `service_charge`، `delivery_fee`، `tax_amount`، `rounding_adjustment`، `grand_total`، `payment_status`.

**التنفيذ (`services/tax.js`):** عند إنشاء الطلب تُقرأ `tax_mode`/`tax_rate` من صف المطعم وتُخزَّن على كل بند (`line_tax_rate`)، ثم:
- `inclusive` (الافتراضي في السعودية): السعر المعروض يشمل الضريبة ⇒ `line_total = round(gross ÷ (1 + rate))` و`line_tax_amount = gross − line_total`، فيبقى إجمالي الزبون هو سعر المنيو.
- `exclusive`: `line_total = gross` و`line_tax_amount = round(gross × rate)` وتُضاف فوق السعر.
- التقريب هللة على مستوى **البند** ثم تُجمع البنود عبر `recalc_order_total`، فمجموع البنود = `grand_total` بلا فرق هللة في فاتورة متعددة البنود.
- `restaurants.tax_rate` هو المصدر، لا 0.15 مكتوبة في الكود؛ وتغييرها لاحقًا لا يغيّر طلبًا سابقًا (snapshot).
- الـ POS يعرض نفس الحساب: `/api/auth/login` و`/api/auth/me` يعيدان `user.restaurant { tax_mode, tax_rate }`، ويحسب `pos.js` صافي/ضريبة كل بند بنفس التقريب بدل `subtotal × 0.15`.

**snapshot على `order_items`:** `unit_price`، `modifier_delta`، `qty`، `line_discount`، `line_tax_rate`، `line_tax_amount`، `line_total`.

**القواعد:**
- الضريبة تُحسب **على مستوى البند ثم تُجمّع**، لا على الإجمالي — هذا ما يمنع فروق الهللة في التقارير.
- `inclusive`: `line_total` صافي البند (السعر ÷ 1+rate) و`line_tax_amount` هو الضريبة المستخرجة منه؛ `exclusive`: `line_total` هو السعر وتُضاف الضريبة فوقه.
- التقريب `HALF_UP` لخانتين، والفرق النهائي في `rounding_adjustment` لا يُوزّع على البنود.
- `service_charge_taxable` و`delivery_fee_taxable` في `restaurants` يحددان إن كانت الرسوم داخل الوعاء الضريبي.
- `tax_rate` يُخزَّن snapshot على الطلب **وعلى كل بند**؛ تغيير المعدل لاحقًا لا يمسّ فواتير سابقة، و`recalc_order_total` يقرأ `orders.tax_mode`/`tax_rate` لا صف المطعم (`migration 28`؛ قبلها كان الإدخال لا يكتبهما فيبقى الافتراضي `inclusive` حتى في مطعم غير شامل).
- **تصنيف الضريبة على السطور:** كل `cac:InvoiceLine` (بما فيها سطرا رسوم التوصيل والخدمة) يحمل `cac:ClassifiedTaxCategory` بـ`cbc:ID` ( `S` خاضع 15%، `Z` صفري، `O` خارج النطاق للرسوم غير الخاضعة) و`cbc:Percent` و`cac:TaxScheme/cbc:ID = VAT`، مع `cbc:RoundingAmount` = صافي السطر + ضريبته. و`cac:TaxTotal` على مستوى الفاتورة يُقسَّم إلى `cac:TaxSubtotal` لكل تصنيف (وعاء + ضريبة + التصنيف + VAT).
- **الرسوم في فاتورة UBL:** `delivery_fee` و`service_charge` تُضافان كسطور `cac:InvoiceLine` مستقلة (بند بكمية 1، `LineExtensionAmount` = صافي الرسم، و`TaxAmount` = ضريبته) حتى يساوي مجموع ضريبة السطور `TaxTotal/TaxAmount`. في `inclusive` يُستخرج الرسم من داخل المبلغ، وفي `exclusive` يُضاف فوقه، والرسم غير الخاضع (`*_taxable = false`) سطر بصافي = إجمالي وبلا ضريبة. `totals.tax_exclusive` = `subtotal + صافي الرسوم` ويُكتب في `LineExtensionAmount`/`TaxExclusiveAmount`، و`TaxInclusiveAmount`/`PayableAmount` = `grand_total`.

**معيار قبول:** مجموع `line_total` = `subtotal`، والفرق بين `grand_total` و`subtotal + tax_amount + service_charge + delivery_fee + rounding_adjustment` يساوي صفرًا في `inclusive` وضريبة الرسوم في `exclusive`، ومجموع `LineExtensionAmount` و`TaxAmount` لسطور XML يساوي `TaxExclusiveAmount` و`TaxTotal` — بالهللة في 10,000 فاتورة مولّدة.

---

### 16.5 الفاتورة الإلكترونية (ZATCA)

**حقول الفاتورة على `orders`:** `invoice_number`، `invoice_uuid`، `invoice_hash`، `qr_payload`، `invoice_type` (`simplified` \| `standard`)، `buyer_name`، `buyer_vat_number`، `issued_at`، `credit_note_of`.

**`invoice_submissions`:** `order_id`، `invoice_uuid`، `phase` (`generation` \| `clearance` \| `reporting`)، `status` (`pending` \| `sent` \| `accepted` \| `warning` \| `rejected`)، `attempts`، `last_error`، `xml_hash`، `submitted_at`.

**التسلسل:**
```
paid → توليد XML (UBL 2.1) → QR (TLV/base64) → توقيع بالشهادة (CSID)
     → إرسال: Clearance للفواتير القياسية / Reporting للمبسطة
     → تخزين النتيجة في invoice_submissions → طباعة النسخة النهائية
```

**القواعد:**
- `invoice_uuid` ثابت لكل فاتورة: إعادة المحاولة تُعيد إرسال نفس الفاتورة، ولا تُنشئ ثانية.
- البيئات: Sandbox → Simulation → Production، وتُختبر كلها قبل الإطلاق. المسار الحقيقي (`ZATCA_MODE=live`) مغطّى باختبار HTTP محلي (`backend/tests/zatca-live.test.js`) يتحقق من مسارَي clearance/reporting، ترويسة Basic، ومحتوى XML (صافي/ضريبة/إجمالي)، وردّ الرفض، وفشل الشبكة — لكن **الإرسال إلى API ZATCA الفعلي لم يُختبر** لعدم توفر شهادة/بيئة.
- الشهادة والمفاتيح في env/secret store فقط، ولا تُسجَّل في logs.
- QR المبسطة يحوي: اسم البائع، الرقم الضريبي، التاريخ/الوقت، الإجمالي، الضريبة (TLV مرمّز base64).
- الإلغاء بعد الإصدار = **إشعار دائن** (`credit_note_of`) برقم جديد، لا حذف ولا تعديل.
- الاحتفاظ 6 سنوات، مع أرشفة شهرية منفصلة عن دورة النسخ الاحتياطي 30 يومًا (§11).

**معيار قبول:** فاتورة مبسطة تُقبل في Simulation، وQR يُقرأ ويعرض المبالغ الصحيحة، وإعادة الإرسال بعد فشل شبكة لا تُكرّر الفاتورة.

---

### 16.6 ترقيم الفواتير (`invoice_sequences`)

| العمود | يخزّن |
|--------|-------|
| `restaurant_id` / `year` | نطاق التسلسل (Unique معًا) |
| `prefix` | بادئة اختيارية للفرع مثل `BR1-2026-` |
| `next_number` / `updated_at` | الرقم التالي ووقت التحديث |

**القواعد:**
- التخصيص داخل transaction: `SELECT ... FOR UPDATE` ثم زيادة ثم commit — بلا فجوات ولا تكرار.
- الرقم لا يُعاد استخدامه، والفاتورة الملغاة تحتفظ برقمها ويأخذ الإشعار الدائن الرقم التالي.
- بداية سنة جديدة = تسلسل جديد بادئته السنة؛ الترحيل لا يعيد الترقيم.
- لا حجز مسبق لرقم قبل الإصدار: الرقم يُستهلك عند إصدار الفاتورة داخليًا فقط.

**معيار قبول:** 20 فاتورة متزامنة → 20 رقمًا متتاليًا بلا فجوة وبلا تكرار.

---

### 16.7 الإضافات والأحجام والوجبات

| الجدول | يخزّن |
|--------|-------|
| `modifier_groups` | الاسم، `selection_type` (`single` \| `multi`)، `min_select`/`max_select`، `required`، الترتيب |
| `modifiers` | الاسم، `price_delta`، `is_size`، `available`، الترتيب |
| `menu_item_modifier_groups` | ربط الصنف بالمجموعة + تجاوزات min/max |
| `order_item_modifiers` | `modifier_id`، `name_snapshot`، `price_delta_snapshot`، `qty` |
| `combo_components` | مكوّنات الوجبة (صنف أب + أصناف فرعية + كمية + إمكانية الاستبدال) |

**القواعد:**
- المجموعة `required` تمنع إضافة الصنف بدون اختيار (تحقق في الـ API لا في الواجهة فقط).
- `single` = خيار واحد كحد أقصى، `multi` بين `min` و`max`.
- فرق السعر يُخزَّن snapshot في `order_item_modifiers`، وتغييره لاحقًا لا يمسّ طلبات سابقة.
- الإضافات تدخل في سعر البند قبل الخصم والضريبة، وتظهر في تذكرة المطبخ بجانب الصنف.
- وجبة مركّبة = سعر أب + مكوّنات؛ المخزون يُخصم للمكوّنات لا للأب.
- إضافة مرتبطة بخامة (مثل جبن إضافي) تُسجَّل في `inventory_usage` كبند مستقل.

**معيار قبول:** صنف بمجموعة إلزامية لا يُضاف بدون اختيار (`400` واضح)، والفاتورة تعرض الإضافة وفرق سعرها داخل البند.

---

### 16.8 تقسيم ودمج ونقل الفواتير

**`order_splits`:** `order_id`، `label` (شخص 1)، `amount_due`، `status` (`open` \| `paid` \| `void`)، `payment_id`، `paid_at`.

**القواعد:**
- تقسيم بالمبلغ أو بالبنود (`order_items.split_id` قابل للـ null)؛ لا يجتمع النوعان في طلب واحد.
- مجموع `amount_due` = `grand_total` بالهللة؛ الدفع لكل جزء مستقل وله مفتاح حاجز.
- الطلب يُغلق (`paid`) فقط عند دفع كل الأجزاء أو إلغاء جزء (`void`) بموافقة `manager` مع سبب.
- فاتورة ضريبية لكل جزء مدفوع (لتجنّب تعقيد إشعارات دائن)، مع الإشارة إلى الطلب الأصلي.
- **الدمج:** نقل بنود من طلب غير مدفوع إلى آخر غير مدفوع، نفس الفرع ونفس الوردية؛ يُمنع لو الطلب مصدره جزء مدفوع.
- **النقل:** تغيير `table_id` مع تحرير الطاولة القديمة وإشغال الجديدة في نفس transaction؛ يُمنع بعد `paid`.
- كل عملية تُسجَّل في `order_status_log` أو ملاحظة الطلب بحسب نوعها.

**معيار قبول:** فاتورة 90 ريالًا مقسّمة 30/30/30 — دفع جزء واحد يجعل الطلب `partial`، ودفع الثلاثة يجعله `paid`، والإجمالي المحصّل 90 بلا فرق.

---

### 16.9 الخصومات والعروض

**`discounts`:** `code`، `type` (`percent` \| `fixed` \| `free_item`)، `value`، `scope` (`order` \| `item` \| `category`)، `min_order_total`، `max_discount`، `applies_to`، `starts_at`/`ends_at`، `usage_limit`، `per_customer_limit`، `requires_approval_over`، `is_active`.

**`order_discounts`:** `order_id`، `order_item_id` (اختياري)، `discount_id` (اختياري للخصم اليدوي)، `type`، `value`، `amount`، `reason`، `applied_by`، `approved_by`، `created_at`.

**القواعد:**
- الخصم يُحسب على **الإجمالي شامل الضريبة** (`subtotal + tax_amount`) لأن هذا ما يدفعه الزبون؛ استخدام الصافي كان يُصغّر كل كود نسبة بقيمة الضريبة. يُخزَّن snapshot (`amount`)، ولا يُعاد حسابه لو تغيّر تعريف العرض.
- **رسوم التوصيل ورسوم الخدمة (migration 27):** `service_charge_rate` تُطبَّق عند إنشاء الطلب على صافي البنود وتُخزَّن في `orders.service_charge`. ضريبة الرسوم تُحسب حسب `tax_mode` وبوابة `delivery_fee_taxable` / `service_charge_taxable`: في `inclusive` يكون الرسم شاملًا الضريبة (تُستخرج وتُبلَّغ داخل الإجمالي)، وفي `exclusive` يُضاف الرسم ثم تُضاف ضريبته فوقه. ضريبة الرسوم تدخل `tax_amount`، و`grand_total = صافي البنود + ضريبة البنود + الرسوم (+ ضريبة الرسوم في exclusive)`.
- **الخصم على مستوى الطلب (migration 25 + 26):** يُوزَّع على البنود تناسبيًا مع الإجمالي، بحد أقصى هللة لكل بند (البند الأخير يأخذ الباقي)، ثم يُعاد حساب صافي/ضريبة كل بند من الإجمالي المخصوم. لذلك `tax_amount` هو ضريبة ما دفعه الزبون فعلًا، و`grand_total = subtotal + tax_amount` (بدون طرح `discount_total` مرة ثانية)، و`discount_total` يبقى للتقارير والتدقيق. إزالة الخصم تعيد توزيع البنود على الإجمالي الأصلي.
- الخصم اليدوي فوق سقف الدور → `approved_by` إلزامي، وإلا `403 DISCOUNT_LIMIT`.
- `usage_limit` يُستهلك بعدّاد atomic داخل transaction، لا بقراءة ثم كتابة.
- لا خصم على طلب مدفوع؛ التصحيح بمرتجع بسبب `correction`.
- خصم على بند واحد يُوزَّع على ضريبته الخاصة لا على إجمالي الفاتورة.

**أنواع العروض (migration 31):** `promotion_kind` هو `manual` أو `happy_hour` أو `bogo` أو `combo` أو `auto`، مع `auto_apply` و`days_of_week` و`start_time`/`end_time` و`buy_qty`/`get_qty`.
- **ساعة سعيدة:** تُطبَّق داخل أيامها ووقتها فقط (توقيت الخادم) وفوق الحد الأدنى للطلب.
- **اشترِ واحصل:** عدد القطع المجانية = `floor(الكمية ÷ buy_qty) × get_qty` بسعر وحدة السطر، ويُختار السطر الأكبر كميةً غير الملغى.
- **كومبو:** خصم على الطلب كله يُفعَّل عند وجود الصنف المحدد في `applies_to` (لا يوجد جدول مجموعة أصناف بعد).
- **العرض قبل الدفع:** الكاشير يستدعي `POST /api/promotions/preview`، فيرى الخصم والإجمالي النهائي قبل الضغط على الدفع. النداءان يستخدمان دالة تسعير واحدة (`quoteAutoPromotions`)، فما يراه الكاشير هو ما يُحصَّل.
- **طلب محفوظ غير مدفوع:** يُرسَل `order_id` في الطلب نفسه، فيسعّر الخادم بنود الطلب المخزنة (ناقص الملغى ومعدّلات الأسعار) مع أي بنود يضيفها الكاشير الآن، ويتجاهل أي عرض مطبَّق عليه أصلًا. فالشاشة تعرض الخصم عند فتح الطلب، لا عند الدفع.
- **التطبيق:** العروض ذات `auto_apply` تُحسب في الكاشير عند الدفع عبر `POST /api/orders/:id/promotions/auto-apply`. التكرار آمن (لا يُضاف العرض مرتين لنفس الطلب)، والخصم لا يتجاوز المتبقي من الفاتورة، والبنود الملغاة لا تدخل في الأساس.
- **التحقق:** الخادم يرفض عرضًا ناقصًا لا يمكن حسابه (`400 promotion_incomplete`): ساعة سعيدة بلا أيام أو وقت، BOGO بلا كميات أو `get_qty > buy_qty`، كومبو بلا صنف، أو نوع تلقائي و`auto_apply` مغلق. تعديل الاسم أو القيمة أو حالة التشغيل لا يمرّ بهذا الفحص، فالعروض القديمة تبقى قابلة للتعديل.
- **الشاشة:** `/promotions.html` (admin/manager) هي المكان الوحيد لإنشاء العروض وتعديلها وإيقافها، والحقول تظهر حسب النوع. `GET /api/discounts` يرجع كل حقول العرض لهذه الشاشة.

**معيار قبول:** عرض 10% على فئة مع خصم يدوي 5 ريالات: الإجمالي والضريبة يعكسان الترتيب (بند → خصم → ضريبة) بلا فرق هللة، ويسجّل من طبّق ومن وافق.

---

### 16.10 الطباعة الحرارية وطابور الطباعة

**`print-agent/`** خدمة محلية على جهاز الكاشير/المطبخ (Node، خارج Docker الـ API):
- **المنفّذ الآن:** `print-agent/worker.js` يتصل بقاعدة البيانات مباشرة عبر `DATABASE_URL` ويسحب `print_jobs` كل 3 ثوانٍ، ثم يبني ESC/POS فعليًا (`print-agent/escpos.js`: init، عنوان مكبّر، بنود، إجماليات، قطع، وصافرة لتذكرة المطبخ) ويرسله عبر `print-agent/transport.js`.
- **النقل (`PRINT_TRANSPORT`):** `file` (بايتات خام في `PRINT_DIR/<job>.bin`)، `tcp` (طابعة شبكة ``PRINT_STATIONS="kitchen=10.0.0.5:9100,bar=10.0.0.6"``)، `console` (تطوير فقط — يطبع النص المُنسَّق)، و`simulate` للأعراض فقط. **الافتراضي في الإنتاج `unconfigured`**: كل مهمة تفشل بـ`print_transport_unconfigured` حتى تضبط النقل، بدل أن تُعلَّم `printed` بلا طابعة. خارج الإنتاج الافتراضي `console`.**لن يُعلَّم أي مهمة `printed` إلا بعد قبول النقل للبايتات**؛ أي فشل يسجل `last_error` ويعيد المحاولة حتى 5 مرات.
- محطة بلا طابعة معرّفة → `printer_not_configured:<station>` بدل نجاح مزيف.
- الحجز ذرّي (`UPDATE ... WHERE status IN ('queued','failed')`)، فلا يطبع وكيلان التذكرة نفسها، والمهمة العالقة في `printing` أكثر من دقيقتين (وكيل مات) تُعاد إلى `queued` مع `last_error` بدل أن تختفي.
- **العربية:** ESC/POS يرسل بايتات لا Unicode؛ اضبط صفحة ترميز الطابعة على CP1256 على الجهاز نفسه (لا يُخمّنها الكود).
- **تنبيه `print:job_failed`:** عامل في الـ API (`lib/print-alerts.js`) يفحص `print_jobs` كل 15 ثانية ويبثّ حدث `print:job_failed` عبر WebSocket لغرفة المطعم مرة واحدة لكل مهمة (عمود `alerted_at` — `migration 29`)، وشاشتا لوحة التحكم وKDS تفتحان بانر الصحة فورًا بدل انتظار دورة الثلاثين ثانية. المهمة التي ما زال لها إعادة تلقائية مجدولة (`next_attempt_at` مستقبلي و`attempts < 5`) لا تُنبَّه؛ إعادة المحاولة اليدوية تُصفّر `alerted_at` كي ينبّه فشل جديد.
- **USB/بلوتوث:** `PRINT_TRANSPORT=usb` أو `bluetooth` يكتب البايتات الخام إلى عقدة الجهاز التي ينشئها النظام: `PRINT_STATIONS="kitchen=/dev/usb/lp0,bar=/dev/rfcomm0"` (على macOS `/dev/tty.Printer-SPP`). الاقتران و`rfcomm bind` مسؤولية النظام لا الوكيل. العقدة غير موجودة أو غير قابلة للفتح → `print_device_unavailable:<device>`، واستخدام محطة شبكة مع وضع جهاز → `print_station_not_a_device`، فلا تنجح مهمة بلا طابعة.

**`print_jobs`:** `restaurant_id`، `type` (`kitchen_ticket` \| `receipt` \| `credit_note` \| `shift_report`)، `order_id`، `station` (`kitchen` \| `bar` \| `cashier`)، `payload` (snapshot JSON)، `status` (`queued` \| `printing` \| `printed` \| `failed` \| `cancelled`)، `attempts`، `last_error`، `printer_name`، `reprint_count`، `created_at`/`printed_at`.

**القواعد:**
- تذكرة المطبخ بلا أسعار، وتُقسَّم حسب `station` المرتبط بقسم المنيو (مشوي/بارد/مشروبات).
- **صحة الطباعة على الشاشة:** `GET /api/print/health` يعيد `failed` و`queued` و`printing` وعمر أقدم مهمة في الطابور، و`needs_attention` إذا فشلت مهمة أو تجاوز الانتظار دقيقتين. شاشتا KDS ولوحة التحكم تسألانه كل 30 ثانية وتُظهران بانرًا أحمر بدل أن تُدفن التذكرة في قاعدة البيانات.
- **تقرير Z تلقائي:** إغلاق الوردية يُدرج مهمة `shift_report` تلقائيًا (`station='cashier'`) تحمل الافتتاحي والمبيعات النقدية والمرتجعات النقدية والمصاريف والسحب والمتوقع والمعدود والفرق، ويعرضها العارض سطرًا سطرًا؛ فشل الطباعة لا يُفشل إغلاق الوردية.
- الفاتورة تُطبع بعد `paid` فقط، وتذكرة المطبخ عند `confirmed`.
- فشل الطابعة **لا يمنع البيع**: المهمة تبقى `queued` بإعادة محاولة تصاعدية (2s → 10s → 60s)، وتنبيه `print:job_failed` للمدير.
- إعادة الطباعة تُسجَّل في `reprint_count`، وتحتاج سببًا بعد المرة الأولى.
- لا حذف مهام؛ تنظيف بعد 90 يومًا مع الاحتفاظ بإحصاء الأعطال.
- لا يوجد agent متاح؟ بديل منفّذ: `frontend/print-a4.html` + `frontend/js/print-a4.js` يستخدمان `window.print()` لطابعة A4 من المتصفح، مع تنبيه أنه ليس ESC/POS (لا قطع/لا درج/لا CP1256).

**معيار قبول:** فصل كابل الطابعة أثناء الخدمة لا يوقف الدفع، وعند إعادته تُطبع المهام المعلّقة بالترتيب.

---

### 16.11 وضع OFFLINE والمزامنة

**التخزين:** `frontend/js/offline-queue.js` (طابور في `localStorage`، لا IndexedDB) + `frontend/js/sync-client.js` لمزامنة الكتالوج.

**الطابور المنفَّذ الآن:** مدخل واحد لكل بيع بمفتاح `clientUuid` ثابت (إعادة الإدخال تحدّث المدخل ولا تكرّره)، ومزامنة واحدة في الوقت الواحد (نقرتا «اتصال» لا ترسلان مرتين)، وتراجع أسّي 5 ثوانٍ → 5 دقائق عند فشل الشبكة/5xx، وردّ 4xx دائم (غير 401/408/429) يوقف المدخل كـ`failed` مع `last_error` بدل تعطيل الطابور، وسقف 200 مدخل يُبلَّغ عنه للكاشير (`queue_full`) بدل إسقاط بيع بصمت. إعادة الإرسال آمنة لأن السيرفر يرد idempotent على `idempotency_key` نفسه.

**المسموح أثناء الانقطاع:**
- إنشاء طلب، تعديل حالته، دفع **نقدي** فقط — كلها تُخزَّن بـ `client_uuid` + `Idempotency-Key`.
- الدفع بالبطاقة **ممنوع** بلا اتصال (يحتاج طرفية/بوابة).

**عند عودة الشبكة:**
1. `POST /api/sync/orders` دفعة مرتّبة لكل جهاز.
2. السيرفر يعالج بالترتيب، ويرفض التعارض بـ `409` مع قائمة `conflicts` بدل الفشل الصامت.
3. `GET /api/sync/catalog?since=` لتحديث المنيو والأسعار والإضافات والطاولات.
4. إعادة فتح WebSocket و`subscribe` من جديد لكل الغرف.

**حدود مقصودة:**
- **لا فاتورة ضريبية offline:** يُطبع إيصال داخلي غير ضريبي، وتُصدر الفاتورة الرسمية عند المزامنة (يحقّق شرط ZATCA والترقيم بلا فجوات).
- اختلاف السعر بين الجهاز والسيرفر → يُحتفظ بسعر الجهاز snapshot ويُعلَّم الطلب `price_mismatch`، ولا يُرفض البيع.
- سقف مبلغ للطلبات offline (إعداد في `restaurants`) وتنبيه واضح للكاشير عند تجاوزه.
- الجهاز يجب أن يكون مسجّلًا (`device_id`)؛ وإلا يُرفض `POST /api/sync/orders`.

**معيار قبول:** 10 طلبات offline ثم مزامنة → 10 طلبات فقط، بلا تكرار، وأي تعارض يظهر في قائمة `conflicts` لا يُفقد بصمت.

---

### 16.12 تعدد الفروع والعزل بـ `restaurant_id`

**القرار:** `restaurant_id` هو **المنشأة** (tenant). جدول `branches` (migration 22) يمثل فروعًا داخل المنشأة (اسم + حالة) مع `branch_id` على `staff`/`orders`؛ إعدادات الضريبة/العنوان تبقى في `restaurants`.

**القواعد:**
- كل جدول تشغيلي يحمل `restaurant_id` مباشرة أو يشتقّه عبر FK موثّق.
- `restaurant_id` يُشتق من التوكن/`staff.restaurant_id` دائمًا؛ أي `restaurant_id` في الـ body يُتجاهَل، والاختلاف يُرجع `403 CROSS_TENANT`.
- الفهارس المركبة تبدأ بـ `restaurant_id`، والمفاتيح الطبيعية فريدة داخله (رقم الطاولة، كود الصنف، كود الخصم).
- تسلسل الفواتير لكل فرع وسنة؛ تقارير التجميع عبر الفروع لـ `admin` فقط.
- موظف فرع لا يسجّل دخول على فرع آخر، ولا يرى بياناته حتى في البحث.
- قائمة الفروع للقراءة متاحة لكل موظف مسجّل (يحتاجها منتقي الفرع في POS)؛ غير الإدارة يرى الفروع النشطة فقط، والإنشاء/التعديل يبقيان لـ `admin`/`manager`.
- منتقي الفرع في POS يبدأ من `staff.branch_id` (يُعاد من `/api/auth/me` و`/api/auth/login`)، ثم آخر اختيار محفوظ على الجهاز (`localStorage: rman-branch`)، ويُختار الفرع تلقائيًا إذا كان هناك فرع نشط واحد؛ تغيير الفرع أثناء طلب مفتوح يطلب تأكيدًا لأن الطلب سيُلغى.
- إسناد الموظف لفرع يتم من نموذج الموظفين في لوحة التحكم: اختيار عند الإنشاء، وقائمة لكل موظف لتغيير الفرع أو إلغاء الإسناد؛ الخادم يرفض `branch_id` لا يتبع نفس `restaurant_id`.
- الترحيل: (1) إضافة القيد والفحص، (2) الفهارس، (3) اختبار عزل آلي قبل أي واجهة فروع.

**بعد مراجعة توزيع الخصم:** قاعدة الخصم تُؤخذ من أسعار البنود الأساسية (`unit_price × qty + modifier_delta − line_discount`) لا من `subtotal + tax`، فخصم ثانٍ لا يُحسب على فاتورة مخصومة أصلًا. `migration 26` تعيد توزيع الخصومات القديمة التي لم تُسعَّر بنودها بعد (العملية idempotent لأنها تُشتق من أسعار البنود). تقسيم الفاتورة بالمبلغ للأصناف يجمع `line_total + line_tax_amount` (الإجمالي شامل الضريبة) لأن `line_total` وحده صافي ولا يغطي الضريبة في مطعم شامل.

**واجهة المستخدم:** كل صفحات الواجهة (`login`, `pos`, `dashboard`, `kds`, `driver`, `menu-admin`) تستخدم `frontend/js/i18n.js` مع قاموس `ar/en` وسمات `data-i18n` / `data-i18n-attr`، والتبديل من زر في شريط التنقل (وفي صفحة الدخول) ويُحفظ في `localStorage: rman-lang` مع ضبط `dir` تلقائيًا. القوائم الديناميكية تعيد رسم نفسها عبر حدث `rman:langchange`.

**معيار قبول:** مستخدم فرع أ يستدعي أي endpoint بمعرّف يخص فرع ب → `404`/`403`، ولا يعود أي صف من فرع آخر في القوائم والتقارير.

---

### 16.13 ملخص الجداول والتأثير

| # | الجدول | يخدم | ملاحظة |
|---|--------|------|--------|
| 17 | `payments` | الدفع الكلي/الجزئي | بديل تفصيلي لحقلي الدفع في `orders` |
| 18 | `refunds` | المرتجعات | ربط بالدفعة والوردية والاعتماد |
| 19 | `order_status_log` | سجل الحالات وزمن التحضير | append-only |
| 20 | `idempotency_keys` | منع الدفع المزدوج | TTL 24/48 ساعة |
| 21 | `invoice_sequences` | ترقيم بلا فجوات | Unique (فرع، سنة) |
| 22 | `invoice_submissions` | ZATCA والمحاولات | لا يُعاد إصدار UUID |
| 23 | `modifier_groups` | مجموعات الإضافات | single/multi + min/max |
| 24 | `modifiers` | الخيارات والأحجام | `price_delta` |
| 25 | `menu_item_modifier_groups` | ربط الصنف بالمجموعة | تجاوزات اختيارية |
| 26 | `order_item_modifiers` | اختيارات العميل | snapshot للسعر والاسم |
| 27 | `combo_components` | الوجبات المركبة | خصم مخزون للمكوّنات |
| 28 | `order_splits` | تقسيم الفاتورة | دفع مستقل لكل جزء |
| 29 | `discounts` | العروض والأكواد | حدود وسقوف |
| 30 | `order_discounts` | الخصم المطبّق | اعتماد فوق السقف |
| 31 | `print_jobs` | طابور الطباعة | فشل الطابعة لا يوقف البيع |

**التأثير على بقية الدليل:** عدد الجداول 31 (§2.3)، وحدات backend جديدة (§2.1)، مجلد `print-agent/` وملفات SQL `06`–`12` (§13)، صلاحيات جديدة (§4)، أحداث WebSocket (§9)، ضوابط أمان وتدقيق (§10)، احتفاظ وأرشفة (§11)، وبنود Checklist (§14).

**ترتيب التنفيذ المقترح (لا يبدأ أي بند قبل الذي قبله):**
1. `restaurant_id` والعزل + سجل الحالات (أساس لا يُبنى فوقه شيء بدونه).
2. المدفوعات والمرتجعات + Idempotency + الوردية (المال).
3. الضريبة + ترقيم الفواتير + ZATCA (الالتزام النظامي).
4. الإضافات ثم التقسيم/الدمج ثم الخصومات (تجربة البيع).
5. الطباعة ثم OFFLINE (الاعتماد التشغيلي).

---

## 17. خطة التنفيذ العملية — من المستودع إلى أول نشر ناجح

هذا القسم يحوّل §3 و§7C إلى ترتيب عمل. القاعدة الحاكمة: **أول ما يُنشر هو هيكل يمشي** (خدمة ترد على `/health` + قاعدة مهيّأة)، ثم تُبنى الميزات فوق نشر يعمل — لا العكس. لا كود هنا، فقط ترتيب الملفات وشروط الانتقال.

### 17.1 ترتيب إنشاء الملفات (دفعات)

| الدفعة | الملفات | لماذا في هذا الموضع | شرط الانتقال للدفعة التالية |
|--------|---------|---------------------|------------------------------|
| 0 | `.gitignore`، `.dockerignore`، `README.md`، `Dockerfile`، `.env.example`، `backend/package.json`، `backend/package-lock.json` | بلاها لا صورة: `npm ci --omit=dev` يحتاج `package.json` + lockfile قبل أي كود | بناء الصورة محليًا ينجح (بلا تشغيل — نقطة الدخول تأتي في الدفعة 2) |
| 1 | `database/01_schema.sql` … `12_printing.sql`، `setup.sh`، `migrate.sh` | المخطط أولًا: كل endpoint يفترض 45 جدولًا | `setup.sh` على قاعدة فارغة + `migrate.sh` مرتين بلا خطأ |
| 2 | `src/index.js`، `src/app.js`، `src/db/pool.js`، `src/docs/` | **الهيكل اليمشي**: خدمة واحدة تخدم `/health` و`express.static` | `/health` يرجع 200 مع حالة DB |
| 3 | `middleware/auth.js`، `middleware/validate.js`، `controllers/auth.js`، `routes/auth.js`، `frontend/login.html` | أول مسار مستخدم حقيقي (JWT + PIN) | دخول `admin` ثم التوكن ثم فتح صفحة محمية |
| 4 | `ws/server.js` (غرفة واحدة لكل مطعم) — **منفّذ** | إثبات أن Traefik يمرّر WebSocket قبل بناء أي real-time | اتصال `wss` من المتصفح + حدث تجريبي يصل |
| 5 | `menu`، `tables`، `orders` + `frontend/pos.html`، `frontend/kds.html` | دورة البيع الأساسية | طلب من POS يظهر فورًا في KDS |
| 6 | `shifts`، `payments`، `refunds`، `order_status_log` + شاشة الوردية في `pos.html` | المال والوردية قبل أي تقارير | طلب مدفوع + تقرير فرق درج صحيح |
| 7 | `services/tax.js` — **منفّذ** (ضريبة شاملة/غير شاملة على مستوى البند) · `services/zatca.js`، `controllers/invoices.js` — البنية والـmock منفّذان، الإرسال الحقيقي **لم يُختبر** بعد | الالتزام النظامي بعد صحة الحسابات | فاتورة مرقّمة بلا فجوة + QR صالح |
| 8 | `modifiers`، `splits`، `discounts` + شاشاتها | تعقيد البيع فوق أساس ثابت | تعديل صنف وتقسيم فاتورة بلا كسر الإجمالي |
| 9 | `controllers/print.js`، `print-agent/worker.js` (ESC/POS فعلي + `transport.js`)، `frontend/js/offline-queue.js`، `frontend/js/kds.js` — **منفّذ** | الاعتماد التشغيلي أخيرًا | طباعة تذكرة على طابعة محددة + 10 طلبات offline تُزامن بلا تكرار |
| 10 | `tests/`، `.github/workflows/ci.yml` | بوابة النشر | CI أخضر على PR |

**صورة الدفعة 0 يجب أن تحقق (وإلا لا تُعتبر منتهية):**
- `node:24-alpine` + مستخدم غير جذري + `HEALTHCHECK` على `/health`.
- `postgresql-client` و`sh`/`bash` مثبّتان — بدونها تفشل هجرات Pre-deployment.
- `.dockerignore` في جذر المستودع ولا يستثني `database/`.
- `npm ci --omit=dev` ينجح من `backend/package-lock.json`، و`engines.node = 24`.

**قاعدة الملفات:** لا يُنشأ ملف قبل أن يكون له مسار مستخدم أو اختبار يستهلكه؛ الملفات اليتيمة تُحذف لا تُترك.

### 17.2 خطوات أول نشر على Coolify

| # | الخطوة | معيار الإتمام |
|---|--------|----------------|
| 1 | VPS: Ubuntu 24.04، 4 GB + 2 GB swap، جدار ناري يفتح 22/80/443 فقط | `free -h` يظهر swap مفعّلة |
| 2 | DNS: سجل A لـ `api.restaurant.com` نحو IP السيرفر | `dig` يرجع IP الصحيح |
| 3 | تثبيت Coolify ثم إنشاء مشروع `restaurant` وتوليد مفتاح SSH للتطبيق | واجهة Coolify تعمل على دومينها |
| 4 | مورد **PostgreSQL 17** داخل المشروع، وأخذ **Internal URL** | المورد يعمل ونسخ احتياطي مجدول مفعّل |
| 5 | إنشاء Application: Private Repo → Build Pack **Dockerfile** → `main` → Base `/` → Dockerfile `/Dockerfile` → port 3000 → الدومين | Coolify يرى المستودع والفرع |
| 6 | ضبط متغيرات البيئة السبعة (§7C — الخطوة 5) قبل أي نشر | لا متغير حرج ناقص، ولا متغير Redis |
| 7 | **أول نشر**: ادفع الدفعات 0 و2 فقط (بلا ميزات) | `https://api.restaurant.com/health` يرجع 200 |
| 8 | تفعيل `migrate.sh` كـ Pre-deployment Command، ثم نشر ثانٍ | 45 جدولًا موجودة، وإعادة النشر لا تُغيّر شيئًا |
| 9 | فحوص الأمان الأساسية: HTTPS، تحويل 80→443، دخول admin، `wss`، حجب 5 محاولات | كل بند يمر يدويًا مرة واحدة |
| 10 | النسخ: Scheduled Backup يومي إلى R2 + **استعادة تجريبية** على قاعدة مؤقتة | استعادة ناجحة وموثّقة بالزمن |
| 11 | البيانات الحقيقية: منيو وموظفون وطاولات، تغيير كل بيانات `05_seed` (لا seed في production)، افتتاح أول وردية | طلب حقيقي واحد من البداية للنهاية |
| 12 | CI + Watch Paths + Auto deploy، ثم Redeploy لإصدار سابق للتأكد من الرجوع | نشر تلقائي عند push، ورجوع ناجح |

### 17.3 تعريف «أول نشر ناجح»

لا يُعتبر النشر ناجحًا إلا بتحقق الستة معًا:
1. `GET /health` يرجع 200 من الإنترنت (لا من داخل السيرفر فقط).
2. `login.html` تُحمَّل عبر HTTPS وتعمل بعد إعادة تحميل كاملة (scope الـ Service Worker).
3. اتصال WebSocket قائم ويستقبل حدثًا واحدًا على الأقل.
4. الجداول 31 موجودة، و`migrate.sh` idempotent عند إعادة التشغيل.
5. نسخة احتياطية موجودة **خارج** السيرفر، وتمّت استعادتها مرة.
6. الرجوع لإصدار سابق يعمل من صفحة Deployments.

### 17.4 قواعد ترتيب لا تُخترق

- لا endpoint قبل جدوله، ولا واجهة قبل الـ endpoint.
- لا ZATCA قبل الضريبة والترقيم؛ ولا مدفوعات قبل `order_status_log`.
- لا offline قبل أن يعمل online بثبات؛ ولا طباعة قبل أن تنجح دورة البيع.
- لا تُفعّل Auto deploy قبل أن ينجح CI على PR واحد على الأقل.
- لا ترفع `replicas` عن 1، ولا تُضف Redis، قبل أن يصبح التوسع الأفقي مطلبًا فعليًا (§3).
- أي خطوة فشلت: تُصلَح في مكانها وتُعاد من نقطة التحقق، لا يُبنى فوقها.

---

*آخر تحديث: نوفمبر 2026 — النظام جاهز للـ production*

---

## 17. عزل المطاعم (Tenancy)

### 17.1 النموذج
- قاعدة بيانات واحدة لجميع المطاعم. كل جدول tenant-scoped يحمل `restaurant_id`.
- السياق (tenant) يُؤخذ من JWT المُتحقق منه (middleware/auth.js) عبر AsyncLocalStorage.
- كل اتصال يضبط `app.restaurant_id` قبل أول statement ويُمسح عند الإرجاع.
- RLS مُفعَّل ومُلزم (FORCE) على 74 جدول tenant + restaurants (المستأجر نفسه).

### 17.2 الدوران (Roles)
- `rman_app`: NOSUPERUSER, NOBYPASSRLS — يشغّل API (الطلبات العادية).
- `rman_system`: NOSUPERUSER, BYPASSRLS — للمسارات cross-tenant (≤12 path).
- `restaurant_user` (owner): هجرات وإصلاحات فقط.
- `systemPool` مسموح فقط في: health check؛ login/refresh؛ public tenant resolution (menu, createPublicOrder, publicOrderStatus, intakeOrder)؛ failed-print sweep؛ error-log retention؛ no-show sweep؛ ZATCA retry sweep؛ email-schedule sweep؛ ops-mail sweeps؛ manager-alert sweep؛ aggregator push sweep؛ expiry waste sweep.

### 17.3 إضافة جدول جديد — قائمة تحقق
1. إضافة عمود `restaurant_id UUID NOT NULL` + backfill من parent.
2. إضافة index (restaurant_id يقود).
3. سياسة RLS: `ENABLE + FORCE`, policy `tenant_isolation` (USING/WITH CHECK = `restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid`).
4. إضافة صف sample في `tests/helpers/tenant-leak-samples.js`.
5. تحقق `tests/rls-coverage.test.js` (strict) يمر.
6. تسجيل migration في `database/migrate.sh`.
7. rollback script في `database/rollback/`.

### 17.4 تشغيل التدقيق
- `npm run audit:tenant` (exit 1 على UNSCOPED غير مسموح).
- `npm run audit:routes`.
- `npm run audit:inventory`.
- `RLS_COVERAGE_STRICT=1 npx jest tests/rls-coverage.test.js`.

### 17.5 التراجع (Rollback)
- `database/rollback/disable_rls_batch1..4.sql` (غير مسجل في migrate.sh).
- تطبيقها يُعطّل السياسات per batch؛ re-run migrations 95-98 يُعيد التفعيل.

## systemPool governance (phase 5)

`systemPool` is limited to 12 approved cross-tenant paths. The list and reasons
live in `backend/scripts/system-pool-allowlist.json`; `npm run audit:system-pool`
(CI gate) fails when a new file uses `systemPool`, when a new dedicated
`pg.Client` LISTEN connection appears, or when an allowlisted path is unused.
The WebSocket fanout listener (`ws/fanout.js`, `application_name =
rman-ws-listener`) is an infrastructure connection (LISTEN only) and is not
counted as a tenant path. Metrics flush/retention use `runWithTenant` and the
existing observability path (`lib/error-log.js`); they add no new path.

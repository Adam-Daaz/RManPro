# خطة متابعة RMan POS — مراحل تنفيذ

الحالة: خطة فقط. لا تنفيذ حتى موافقة المالك.
القاعدة: كل مرحلة = كود + اختبارات + CI أخضر + commit/push على `beam`.

| المرحلة | الهدف | الحالة |
|---|---|---|
| P0 | إغلاق عزل المستأجرين (RLS/leak scan/benchmarks) | تم (0.884.0) |
| P1 | POS غير متصل + حل التعارضات | تم (0.885.0) |
| P2 | KDS في الوقت الفعلي (WebSocket) | تم (0.886.0) |
| P3 | أوامر الشراء + الاستلام | تم (0.887.0) |
| P4 | خصم المخزون عند الدفع (وصفات) | تم (0.888.0) |
| P5 | تحليلات (هدر/عملاء/موردين) | تم (0.889.0) |
| P6 | أتمتة إعادة الطلب | تم (0.890.0) |
| P7 | دفع idempotent | تم (0.891.0) |
| P8 | موافقات role-based | تم (0.892.0) |
| P9 | تسعير/عروض per branch | تم (0.893.0) |
| P10 | توقعات الطلب | تم (0.894.0) |
| P11 | تصدير/نسخ احتياطي per tenant | تم (0.895.0) |

## P0 — عزل المستأجرين
- الخطوات: مراجعة قائمة القبول في `plan-tenant-isolation.md`؛ تشغيل leak scan؛ التحقق من RLS لكل جدول فيه `restaurant_id`؛ قياس benchmark p95؛ إغلاق الفجوات.
- الملفات: `database/migrations/`, `backend/scripts/audit-*.js`, `.github/workflows/ci.yml`.
- معيار النجاح: كل بنود القائمة مغلقة، CI أخضر، تقرير مرفق.

## P1 — POS غير متصل + حل التعارضات
- الخطوات: مفاتيح idempotency لكل طلب؛ كشف تعارض عبر `updated_at`/version؛ شاشة حل تعارض (keep local/server/merge)؛ مزامنة جزئية؛ اختبارات duplicate/conflict/partial.
- الملفات: `frontend/js/pos.js`, `backend/src/controllers/orders*`, `backend/src/routes/*`.
- معيار النجاح: لا فقد بيانات عند offline→online، والتعارضات مرئية وقابلة للحل.

## P2 — KDS في الوقت الفعلي
- الخطوات: endpoint `/ws/kds` مع auth token؛ بث تغيير الحالة من orders controller؛ عميل KDS مع reconnect+backoff؛ fallback polling؛ اختبارات broadcast/reconnect.
- الملفات: `backend/src/ws/server.js`, `frontend/js/kds.js`, `backend/src/controllers/orders*`.
- معيار النجاح: تحديث KDS خلال <1s.

## P3 — أوامر الشراء + الاستلام
- الخطوات: جداول `suppliers`, `purchase_orders`, `po_items`؛ إنشاء PO؛ استلام partial/full؛ تحديث `inventory_stock` (qty + cost avg)؛ اختبارات.
- الملفات: `database/migrations/`, `backend/src/controllers/purchasing*`, `frontend/js/*`.
- معيار النجاح: دورة شراء كاملة تعمل وتحدّث المخزون.

## P4 — خصم المخزون عند الدفع
- الخطوات: جداول `recipes`, `inventory_stock`؛ خصم عند الدفع حسب الوصفة؛ عكس عند الإلغاء/الاسترجاع؛ تنبيه نقص؛ اختبارات.
- الملفات: `backend/src/controllers/orders*`, `backend/src/services/inventory*`, `frontend/js/recipes.js`.
- معيار النجاح: الدفع يخصم، والإلغاء يعيد.

## P5 — تحليلات
- 5a الهدر: فلتر type+item+date في تقرير transactions + بطاقة.
- 5b العملاء: visits + total spend + segment (new/regular/VIP).
- 5c الموردين: on-time % + price trend.
- الملفات: `backend/src/controllers/reports*`, `frontend/js/customers.js`, `frontend/js/suppliers.js`.
- معيار النجاح: كل تقرير يعرض القيم المطلوبة.

## P6 — أتمتة إعادة الطلب
- الخطوات: حد أدنى للمخزون؛ تنبيه/إنشاء PO مقترح عند النقص؛ اختبارات.
- الملفات: `backend/src/services/inventory*`, `backend/src/controllers/purchasing*`.
- معيار النجاح: تنبيه يظهر عند النقص.

## P7 — دفع idempotent
- الخطوات: مفتاح idempotency للدفع؛ رفض التكرار؛ إعادة محاولة آمنة؛ اختبارات.
- الملفات: `backend/src/controllers/payments*`, `frontend/js/pos.js`.
- معيار النجاح: لا خصم مزدوج.

## P8 — موافقات role-based
- الخطوات: صلاحيات للخصومات/المرتجعات؛ طلب موافقة + سجل تدقيق؛ اختبارات.
- الملفات: `backend/src/middleware/auth*`, `backend/src/controllers/orders*`, `frontend/js/orders.js`.
- معيار النجاح: الإجراء الحساس يحتاج موافقة ويُسجّل.

## P9 — تسعير/عروض per branch
- الخطوات: جدول أسعار/عروض حسب الفرع؛ تطبيق في POS؛ اختبارات.
- الملفات: `database/migrations/`, `backend/src/controllers/menu*`, `frontend/js/pos.js`.
- معيار النجاح: السعر يختلف حسب الفرع.

## P10 — توقعات الطلب
- الخطوات: تجميع مبيعات تاريخية؛ نموذج بسيط (متوسط متحرك)؛ عرض في التقارير؛ اختبارات.
- الملفات: `backend/src/controllers/reports*`, `frontend/js/dashboard.js`.
- معيار النجاح: توقع معروض لفترة مختارة.

## P11 — تصدير/نسخ احتياطي per tenant
- الخطوات: تصدير بيانات مستأجر؛ تمرين restore؛ اختبارات.
- الملفات: `backend/src/controllers/admin*`, `deployment/restore-check.sh`.
- معيار النجاح: تصدير/استعادة ناجحة ومعزولة.

## ترتيب التنفيذ
P0 → P1 → P2 → P3 → P4 → P5 → P6 → P7 → P8 → P9 → P10 → P11

## ملاحظات
- لا تبدأ أي مرحلة حتى موافقة المالك.
- كل مرحلة تُختبر وتوثق وتُحدَّث في CHANGELOG.

## متابعة P12–P20 (ما عدا ZATCA e-invoicing)

الفرع: `beam` → `origin/beam`.  
الإصدار الحالي: `0.905.2`.

### مبادئ
- مرحلة واحدة = commit + push + bump `backend/package.json` + تحديث `frontend/js/nav.js`.
- تشغيل الاختبارات ذات الصلة قبل كل commit.
- لا تبدأ مرحلة جديدة قبل إغلاق السابقة.


## المراحل

### P12 — تنبيهات المخزون اللحظية في نقطة البيع (WebSocket) ✅ (0.897.0)
- الهدف: إيقاف بيع صنف نفد للتو.
- النطاق: حدث `inventory:alert` عبر WS؛ اشتراك في `pos.js`؛ تعطيل زر إضافة صنف نفد.
- اختبارات: WS + POS unit.
- إصدار: 0.897.0.

### P13 — حجز الطاولات وقائمة الانتظار ✅ (0.898.0)
- الهدف: ملء المزيد من الطاولات.
- النطاق: جدول `reservations`، CRUD، تقويم في الواجهة، ربط بالطاولة.
- اختبارات: reservations API + RLS.
- إصدار: 0.898.0.

### P14 — جدولة الموظفين وتحليل تكلفة العمل ✅ (0.899.0)
- الهدف: خفض تكلفة العمل.
- النطاق: جداول `shifts`، تقرير تكلفة العمل، تنبيهات تجاوز.
- اختبارات: scheduling + reports.
- إصدار: 0.899.0.

### P15 — بوابة الموردين وإعادة طلب تلقائي ✅ (0.900.0)
- الهدف: تقليل العمل اليدوي ومنع نفاد المخزون.
- النطاق: supplier login، auto-PO من min stock، إشعار.
- اختبارات: suppliers + purchase orders.
- إصدار: 0.900.0.

### P16 — تتبع طلب العميل وإيصال رقمي (QR) ✅ (0.901.0)
- الهدف: تقليل أسئلة "أين طلبي" وتكلفة الطباعة.
- النطاق: صفحة حالة طلب عامة، QR على الإيصال.
- اختبارات: public order status.
- إصدار: 0.901.0.

### P17 — برنامج الولاء وتقرير ROI للعروض ✅ (0.902.0)
- الهدف: زيادة التكرار وقياس فعالية الخصومات.
- النطاق: نقاط الولاء، استرداد، تقرير ROI.
- اختبارات: loyalty + discounts.
- إصدار: 0.902.0.

### P18 — تحليل وقت التحضير في المطبخ وتنبيهات الاختناق ✅ (0.903.0)
- الهدف: تحسين أوقات التذكرة.
- النطاق: timestamps على KDS، تقرير متوسط وقت التحضير، تنبيه.
- اختبارات: KDS + reports.
- إصدار: 0.903.0.

### P19 — تنبيهات الاحتيال وإساءة الاستخدام ✅ (0.904.0)
- الهدف: حماية الإيرادات.
- النطاق: قواعد void/comp/discount، لوحة تنبيهات.
- اختبارات: audit + alerts.
- إصدار: 0.904.0.

### P20 — تطبيق كاشير موبايل (PWA) ✅ (0.905.0)
- الهدف: أخذ الطلبات على الطاولة بدون أجهزة جديدة.
- النطاق: manifest، service worker، تثبيت، offline cache.
- اختبارات: frontend-pages + PWA audit.
- إصدار: 0.905.0.

## ترتيب التنفيذ
P12 → P13 → P14 → P15 → P16 → P17 → P18 → P19 → P20.
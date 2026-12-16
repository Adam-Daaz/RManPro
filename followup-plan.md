# خطة المتابعة (Follow-up Plan)

## النطاق
6 ميزات (3، 5، 6، 7، 8، 10) من قائمة الاقتراحات. لا تبدأ أي تنفيذ حتى يُعتمد.

---

## 3. خصم المخزون تلقائياً عند البيع (مرتبط بالوصفات)

**الهدف:** عند إغلاق/دفع طلب، خصم مكونات كل صنف حسب وصفته.

**المراحل:**
1. مخطط: جدول `recipes` (menu_item_id, ingredient_id, quantity, unit) + `inventory_stock` (ingredient_id, branch_id, qty, unit).
2. خصم عند الدفع: لكل order_item، جلب recipe، خصم qty*recipe_qty من المخزون (transaction).
3. عكس عند الإلغاء/الاسترجاع: إرجاع المخزون.
4. تنبيه نقص: عندما qty < threshold، إشعار (email أو in-app).
5. اختبارات: خصم، عكس، تنبيه.

**معيار النجاح:** دفع طلب يخصم المخزون تلقائياً؛ إلغاء يعيد المخزون.

---

## 5. دفع KDS في الوقت الفعلي (WebSocket)

**الهدف:** استبدال polling بدفع WebSocket عند تغيير حالة الطلب.

**المراحل:**
1. خادم WS: endpoint `/ws/kds`, auth via token.
2. بث: عند تغيير status في orders controller، بث event إلى subscribers للفرع.
3. عميل KDS: اشتراك، تحديث DOM، reconnect + backoff.
4. fallback: polling إذا WS غير متاح.
5. اختبارات: broadcast، reconnect.

**معيار النجاح:** KDS يتحدث خلال <1s بعد تغيير حالة.

---

## 6. تقوية POS غير المتصل + حل التعارضات

**الهدف:** مزامنة موثوقة + حل تعارضات.

**المراحل:**
1. idempotency keys: كل order sync يحمل client-generated id; الخادم يرفض التكرار.
2. كشف تعارض: مقارنة updated_at/version؛ если mismatch → conflict.
3. UI تعارض: عرض الاختلافات، اختيار "keep local" / "keep server" / "merge".
4. مزامنة جزئية: sync orders succeeded even if some fail.
5. اختبارات: duplicate sync, conflict detection, partial sync.

**معيار النجاح:** لا فقد بيانات عند offline→online؛ تعارضات مرئية وقابلة للحل.

---

## 7. أوامر شراء للموردين + استلام

**الهدف:** إغلاق حلقة المشتريات.

**المراحل:**
1. مخطط: `suppliers`, `purchase_orders` (supplier_id, branch_id, status, total), `po_items`.
2. إنشاء PO: اختيار مورد + أصناف + كميات + تكلفة.
3. استلام: partial/full; تحديث inventory_stock (qty + cost avg).
4. حالات: draft → sent → partial → received → closed.
5. اختبارات: create, receive partial, stock update.

**معيار النجاح:** استلام PO يحدّث المخزون والتكلفة.

---

## 8. ولاء العملاء / نقاط

**الهدف:** كسب نقاط على الشراء، استرداد لخصم.

**المراحل:**
1. مخطط: `customer_points` (customer_id, balance, lifetime), `points_transactions` (type, amount, order_id).
2. كسب: rate configurable (e.g. 1 point per 1 SAR) عند الدفع.
3. استرداد: at POS, apply points as discount (configurable rate).
4. عرض رصيد في customer profile + POS.
5. اختبارات: earn, redeem, balance.

**معيار النجاح:** نقاط تُكتسب وتُسترد correctamente؛ رصيد يظهر.

---

## 10. تتبع الهدر والصلاحية (FIFO)

**الهدف:** تقليل تكلفة الطعام عبر تتبع lots والهدر.

**المراحل:**
1. مخطط: `inventory_lots` (ingredient_id, branch_id, qty, expiry_date, cost), `waste_events` (ingredient_id, qty, reason, date).
2. FIFO: عند خصم (feature 3)، consume from earliest expiry lot.
3. إدخال هدر: qty, reason (expired/spoiled/prep), date.
4. تقرير هدر: by reason, by period, by ingredient.
5. اختبارات: FIFO consumption, waste recording, report.

**معيار النجاح:** consumption FIFO؛ تقرير هدر دقيق.

---

## الترتيب المقترح
1. #3 (inventory auto-deduct) — foundation for #7 and #10.
2. #10 (FIFO/waste) — builds on #3.
3. #7 (POs/receiving) — feeds inventory.
4. #5 (KDS WS) — independent, high UX value.
5. #6 (offline hardening) — reliability.
6. #8 (loyalty) — revenue, independent.

## ما لا أفعل الآن
- لا كود، لا commit، لا push. awaiting approval.

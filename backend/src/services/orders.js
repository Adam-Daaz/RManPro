"use strict";

/**
 * منطق مشترك للطلبات. قاعدة البيانات هي المرجع في الإجماليات:
 * triggers (trg_order_items_recalc / trg_payments_recalc) تعيد حساب subtotal/tax/grand_total
 * وحالة الدفع، والخصم من المخزون يتم تلقائيًا عند الانتقال إلى confirmed.
 * لذلك لا نحسب الإجماليات ولا نخصم المخزون هنا.
 */
const { badRequest, notFound } = require("../lib/http-error");
const { safely, enqueueKitchenTickets, enqueueReceipt } = require("./printing");


const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/**
 * سطر الطلب. اتفاقية التخزين (لأن trigger الإجمالي يجمع line_total + line_tax_amount):
 *  - line_total = الصافي قبل الضريبة، line_tax_amount = الضريبة، فيكون المجموع = السعر النهائي.
 *  - inclusive: السعر المعروض يشمل الضريبة → نفصلها. exclusive: تُضاف فوق السعر.
 */
function priceLine({ unitPrice, modifierDelta, qty, taxMode, taxRate }) {
  const gross = round2((Number(unitPrice) + Number(modifierDelta)) * qty);
  if (taxMode === "inclusive") {
    const net = round2(gross / (1 + taxRate));
    return { lineTotal: net, lineTax: round2(gross - net) };
  }
  return { lineTotal: gross, lineTax: round2(gross * taxRate) };
}

const OPEN_STATUSES_SQL = `('pending','confirmed','preparing','ready','served','out_for_delivery')`;

/** يفرّغ الطاولة إن لم يبقَ عليها طلب مفتوح. */
async function freeTableIfIdle(client, tableId) {
  if (!tableId) return;
  await client.query(
    `UPDATE tables SET status = 'free'
      WHERE id = $1 AND status = 'occupied'
        AND NOT EXISTS (SELECT 1 FROM orders WHERE table_id = $1 AND status IN ${OPEN_STATUSES_SQL})`,
    [tableId]
  );
}

/** يغيّر حالة الطلب ويكتب سجلًا في order_status_log (جدول لا يقبل التعديل). */
async function setOrderStatus(client, { order, toStatus, user, source = "pos", note = null }) {
  await client.query("UPDATE orders SET status = $2 WHERE id = $1", [order.id, toStatus]);
  await client.query(
    `INSERT INTO order_status_log
       (restaurant_id, order_id, from_status, to_status, changed_by, role_at_time, source, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [order.restaurant_id, order.id, order.status, toStatus, user.sub, user.role, source, note]
  );
  if (toStatus === "paid" || toStatus === "cancelled") {
    await freeTableIfIdle(client, order.table_id);
  }
  // الطباعة لا تمنع البيع أبدًا (SAVEPOINT داخل safely)
  if (toStatus === "confirmed") await safely(client, () => enqueueKitchenTickets(client, order.id));
  if (toStatus === "paid") await safely(client, () => enqueueReceipt(client, order.id));
}

/** يجلب الطلب مقفولًا (FOR UPDATE) ضمن مطعم المستخدم، أو يرمي 404. */
async function lockOrder(client, restaurantId, orderId) {
  const { rows } = await client.query(
    "SELECT * FROM orders WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
    [orderId, restaurantId]
  );
  if (!rows[0]) throw notFound("order not found");
  return rows[0];
}

const ORDER_COLUMNS = `o.id, o.order_number, o.order_type, o.status, o.payment_status, o.table_id,
  o.customer_id, o.subtotal, o.discount_total, o.tax_amount, o.grand_total, o.notes,
  o.price_mismatch, o.created_at, o.updated_at`;

// يقرأ الطلب مع بنوده بعد أن حدّثت الـ triggers الإجماليات.
async function loadOrder(db, restaurantId, orderId) {
  const { rows } = await db.query(`SELECT ${ORDER_COLUMNS} FROM orders o WHERE o.id = $1 AND o.restaurant_id = $2`, [
    orderId,
    restaurantId,
  ]);
  if (!rows[0]) throw notFound("order not found");
  const items = await db.query(
    `SELECT oi.id, oi.menu_item_id, oi.name_snapshot AS name, oi.qty AS quantity, oi.unit_price,
            oi.modifier_delta, oi.line_total, oi.line_tax_amount, oi.status, oi.notes,
            COALESCE((SELECT json_agg(json_build_object('id', m.modifier_id, 'name', m.name_snapshot, 'price_delta', m.price_delta_snapshot))
                        FROM order_item_modifiers m WHERE m.order_item_id = oi.id), '[]') AS modifiers
       FROM order_items oi WHERE oi.order_id = $1 ORDER BY oi.sort_order`,
    [orderId]
  );
  return { ...rows[0], items: items.rows };
}


/** أجزاء تقسيم الطلب مع بنودها. */
async function readSplits(db, orderId) {
  const { rows } = await db.query(
    `SELECT s.id, s.label, s.amount_due, s.status, s.payment_id, s.paid_at,
            COALESCE((SELECT json_agg(json_build_object('id', oi.id, 'name', oi.name_snapshot, 'quantity', oi.qty) ORDER BY oi.sort_order)
                        FROM order_items oi WHERE oi.split_id = s.id), '[]') AS items
       FROM order_splits s WHERE s.order_id = $1 ORDER BY s.created_at, s.label`,
    [orderId]
  );
  return rows;
}

module.exports = {
  readSplits,
  round2,
  priceLine,
  freeTableIfIdle,
  setOrderStatus,
  lockOrder,
  loadOrder,
  ORDER_COLUMNS,
  badRequest,
};

"use strict";

const { badRequest, conflict } = require("../lib/http-error");
const { setOrderStatus } = require("./orders");

const PAYABLE_STATUSES = ["confirmed", "preparing", "ready", "served"];

/**
 * يسجّل دفعة على طلب مقفول. حالة الدفع (unpaid/partial/paid) يحدّثها trigger في القاعدة.
 * idempotency: نفس (restaurant_id, idempotency_key) لا يُسجَّل مرتين — يُعاد الطلب كما هو.
 * إن اكتمل السداد والطلب served → ينتقل إلى paid.
 */
async function recordPayment(client, { order, amount, tip = 0, method, idempotencyKey, user }) {
  const existing = await client.query(
    "SELECT * FROM payments WHERE restaurant_id = $1 AND idempotency_key = $2",
    [order.restaurant_id, idempotencyKey]
  );
  if (existing.rows[0]) {
    // نفس المفتاح يعني نفس الطلب تمامًا؛ وإلا فهو خطأ من العميل (لا نُرجع دفعة طلب آخر بصمت).
    const prev = existing.rows[0];
    if (prev.order_id !== order.id || prev.method !== method || Number(prev.amount) !== Number(amount)) {
      throw conflict("this Idempotency-Key was already used for a different payment", "idempotency_conflict");
    }
    return { payment: prev, replayed: true };
  }

  if (!PAYABLE_STATUSES.includes(order.status)) {
    throw badRequest(`order cannot be paid in status "${order.status}"`);
  }

  const { rows: sums } = await client.query(
    "SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE order_id = $1",
    [order.id]
  );
  const remaining = Number(order.grand_total) - Number(sums[0].paid);
  if (remaining <= 0) throw badRequest("order is already fully paid");
  if (Number(amount) > remaining + 0.005) {
    throw badRequest(`amount exceeds remaining balance (${remaining.toFixed(2)})`);
  }

  const { rows: shift } = await client.query(
    "SELECT id FROM shifts WHERE staff_id = $1 AND status = 'open' ORDER BY opened_at DESC LIMIT 1",
    [user.sub]
  );

  if (method === "cash" && !shift[0]) {
    throw conflict("open a shift before accepting cash payments", "shift_not_open");
  }

  const { rows } = await client.query(
    `INSERT INTO payments (restaurant_id, order_id, shift_id, method, amount, tip_amount, idempotency_key, received_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [order.restaurant_id, order.id, shift[0]?.id || null, method, amount, tip, idempotencyKey, user.sub]
  );

  // trigger حدّث payment_status؛ نقرأ الحالة الجديدة
  const { rows: fresh } = await client.query(
    "SELECT status, payment_status, grand_total FROM orders WHERE id = $1",
    [order.id]
  );
  if (fresh[0].payment_status === "paid" && fresh[0].status === "served") {
    await setOrderStatus(client, { order: { ...order, status: "served" }, toStatus: "paid", user });
  }

  return { payment: rows[0], replayed: false, order: fresh[0] };
}

module.exports = { recordPayment, PAYABLE_STATUSES };

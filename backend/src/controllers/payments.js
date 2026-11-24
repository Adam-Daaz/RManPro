"use strict";

const crypto = require("node:crypto");

const { pool } = require("../db/pool");
const { withTransaction } = require("../db/tx");
const { badRequest, notFound, forbidden, conflict } = require("../lib/http-error");
const { lockOrder, loadOrder } = require("../services/orders");
const { recordPayment } = require("../services/payments");

// مرتجع يتجاوز أيًّا من الحدّين → يبقى pending حتى يعتمده manager/admin (docs/PROJECT_GUIDE.md §16.1)
const REFUND_AUTO_LIMIT = 100;
const REFUND_AUTO_PCT = 0.1;
const APPROVER_ROLES = ["manager", "admin"];

const idempotencyKey = (req) => {
  const key = req.get("Idempotency-Key");
  if (!key || key.length < 8) throw badRequest("Idempotency-Key header is required (min 8 chars)");
  return key;
};

// ── POST /api/orders/:id/payments ────────────────────────────────────────────
async function createPayment(req, res) {
  const key = idempotencyKey(req);
  const result = await withTransaction(async (client) => {
    const order = await lockOrder(client, req.restaurant_id, req.params.id);
    const paid = await recordPayment(client, {
      order,
      amount: req.body.amount,
      tip: req.body.tip_amount,
      method: req.body.payment_method,
      idempotencyKey: key,
      user: req.user,
    });
    return { paid, order: await loadOrder(client, req.restaurant_id, order.id) };
  });

  if (result.paid.replayed) res.set("Idempotent-Replay", "true");
  res.status(result.paid.replayed ? 200 : 201).json({ payment: result.paid.payment, order: result.order });
}

// ── GET /api/orders/:id/payments ─────────────────────────────────────────────
async function getOrderPayments(req, res) {
  const order = await pool.query("SELECT id, grand_total, payment_status FROM orders WHERE id = $1 AND restaurant_id = $2", [
    req.params.id,
    req.restaurant_id,
  ]);
  if (!order.rows[0]) throw notFound("order not found");

  const payments = await pool.query(
    `SELECT id, method, amount, tip_amount, status, shift_id, received_by, created_at
       FROM payments WHERE order_id = $1 ORDER BY created_at`,
    [req.params.id]
  );
  const refunds = await pool.query(
    `SELECT id, payment_id, amount, refund_method, reason_code, notes, status, requested_by, approved_by, created_at, approved_at
       FROM refunds WHERE order_id = $1 ORDER BY created_at`,
    [req.params.id]
  );

  const sum = (rows, pred = () => true) => rows.filter(pred).reduce((t, r) => t + Number(r.amount), 0);
  res.json({
    order: order.rows[0],
    payments: payments.rows,
    refunds: refunds.rows,
    totals: {
      paid: sum(payments.rows),
      refunded: sum(refunds.rows, (r) => r.status === "approved"),
      pending_refunds: sum(refunds.rows, (r) => r.status === "pending"),
    },
  });
}

// ── POST /api/orders/:id/refund ──────────────────────────────────────────────
async function createRefund(req, res) {
  const key = idempotencyKey(req);
  const body = req.body;
  const requestHash = crypto.createHash("sha256").update(JSON.stringify({ order: req.params.id, ...body })).digest("hex");

  const out = await withTransaction(async (client) => {
    const restaurantId = req.restaurant_id;

    const prior = await client.query(
      `SELECT request_hash, response_status, response_body FROM idempotency_keys
        WHERE restaurant_id = $1 AND scope = 'refunds.create' AND key = $2 AND expires_at > now()`,
      [restaurantId, key]
    );
    if (prior.rows[0]) {
      if (prior.rows[0].request_hash !== requestHash) {
        throw conflict("this Idempotency-Key was used with a different request", "idempotency_conflict");
      }
      return { status: prior.rows[0].response_status, body: prior.rows[0].response_body, replayed: true };
    }

    const order = await lockOrder(client, restaurantId, req.params.id);

    const { rows: totals } = await client.query(
      `SELECT (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE order_id = $1) AS captured,
              (SELECT COALESCE(SUM(amount), 0) FROM refunds WHERE order_id = $1 AND status IN ('approved','pending')) AS claimed`,
      [order.id]
    );
    const available = Number(totals[0].captured) - Number(totals[0].claimed);
    if (available <= 0) throw badRequest("nothing left to refund on this order");
    if (body.amount > available + 0.005) throw badRequest(`amount exceeds refundable balance (${available.toFixed(2)})`);

    let originalShiftId = null;
    if (body.payment_id) {
      const { rows: pay } = await client.query(
        `SELECT p.amount, p.shift_id,
                (SELECT COALESCE(SUM(r.amount), 0) FROM refunds r WHERE r.payment_id = p.id AND r.status IN ('approved','pending')) AS claimed
           FROM payments p WHERE p.id = $1 AND p.order_id = $2`,
        [body.payment_id, order.id]
      );
      if (!pay[0]) throw badRequest("payment not found on this order");
      if (body.amount > Number(pay[0].amount) - Number(pay[0].claimed) + 0.005) {
        throw badRequest("amount exceeds the refundable balance of that payment");
      }
      originalShiftId = pay[0].shift_id;
    }

    const { rows: shift } = await client.query(
      "SELECT id FROM shifts WHERE staff_id = $1 AND status = 'open' ORDER BY opened_at DESC LIMIT 1",
      [req.user.sub]
    );
    if (body.refund_method === "cash" && !shift[0]) throw badRequest("open a shift before issuing a cash refund");

    const isApprover = APPROVER_ROLES.includes(req.user.role);
    const withinLimit = body.amount <= REFUND_AUTO_LIMIT && body.amount <= Number(order.grand_total) * REFUND_AUTO_PCT;
    const autoApprove = isApprover || withinLimit;

    // يُنشأ pending دائمًا ثم يُعتمد بـ UPDATE: triggers المرتجع (إعادة المخزون وحالة الدفع) تعمل على UPDATE فقط.
    const { rows: created } = await client.query(
      `INSERT INTO refunds (restaurant_id, order_id, payment_id, amount, refund_method, reason_code, notes,
                            requested_by, shift_id, original_shift_id, restock, reference)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
      [
        restaurantId,
        order.id,
        body.payment_id || null,
        body.amount,
        body.refund_method,
        body.reason_code,
        body.notes || null,
        req.user.sub,
        shift[0]?.id || null,
        originalShiftId,
        body.restock,
        body.reference || null,
      ]
    );
    const refundId = created[0].id;

    if (autoApprove) {
      await client.query("UPDATE refunds SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1", [
        refundId,
        req.user.sub,
      ]);
    }

    const { rows: refund } = await client.query("SELECT * FROM refunds WHERE id = $1", [refundId]);
    const { rows: fresh } = await client.query("SELECT payment_status FROM orders WHERE id = $1", [order.id]);
    const body201 = { refund: refund[0], order: { id: order.id, payment_status: fresh[0].payment_status } };

    await client.query(
      `INSERT INTO idempotency_keys (restaurant_id, scope, key, request_hash, response_status, response_body, resource_id, expires_at)
       VALUES ($1, 'refunds.create', $2, $3, 201, $4, $5, now() + interval '24 hours')`,
      [restaurantId, key, requestHash, JSON.stringify(body201), refundId]
    );
    return { status: 201, body: body201, replayed: false };
  });

  if (out.replayed) res.set("Idempotent-Replay", "true");
  res.status(out.replayed ? 200 : out.status).json(out.body);
}

// ── GET /api/refunds ─────────────────────────────────────────────────────────
async function listRefunds(req, res) {
  const where = ["r.restaurant_id = $1"];
  const params = [req.restaurant_id];
  if (req.query.status) {
    params.push(req.query.status);
    where.push(`r.status = $${params.length}`);
  }
  if (req.query.from) {
    params.push(req.query.from);
    where.push(`r.created_at >= $${params.length}::date`);
  }
  if (req.query.to) {
    params.push(req.query.to);
    where.push(`r.created_at < ($${params.length}::date + 1)`);
  }
  if (!APPROVER_ROLES.includes(req.user.role)) {
    params.push(req.user.sub);
    where.push(`r.requested_by = $${params.length}`); // الكاشير يرى مرتجعاته فقط
  }

  const { rows } = await pool.query(
    `SELECT r.id, r.order_id, o.order_number, r.payment_id, r.amount, r.refund_method, r.reason_code, r.notes,
            r.status, r.requested_by, r.approved_by, r.restock, r.created_at, r.approved_at
       FROM refunds r JOIN orders o ON o.id = r.order_id
      WHERE ${where.join(" AND ")} ORDER BY r.created_at DESC LIMIT 200`,
    params
  );
  res.json({ refunds: rows });
}

// ── PATCH /api/refunds/:id/approve ───────────────────────────────────────────
async function approveRefund(req, res) {
  const { decision } = req.body;

  const refund = await withTransaction(async (client) => {
    const { rows } = await client.query("SELECT * FROM refunds WHERE id = $1 AND restaurant_id = $2 FOR UPDATE", [
      req.params.id,
      req.restaurant_id,
    ]);
    const current = rows[0];
    if (!current) throw notFound("refund not found");
    if (current.status !== "pending") throw conflict(`refund is already ${current.status}`);
    if (decision === "approved" && current.requested_by === req.user.sub && req.user.role !== "admin") {
      throw forbidden("you cannot approve your own refund request");
    }

    if (decision === "approved") {
      await client.query("UPDATE refunds SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1", [
        current.id,
        req.user.sub,
      ]);
    } else {
      await client.query("UPDATE refunds SET status = 'rejected' WHERE id = $1", [current.id]);
    }
    return (await client.query("SELECT * FROM refunds WHERE id = $1", [current.id])).rows[0];
  });

  res.json({ refund });
}

module.exports = { createPayment, getOrderPayments, createRefund, listRefunds, approveRefund };

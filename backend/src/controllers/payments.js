"use strict";

const crypto = require("node:crypto");
const { pool } = require("../db/pool");

/**
 * POST /api/orders/:id/payments - Add a payment to an order
 */
async function addPayment(req, res) {
  const { id: orderId } = req.params;
  const { amount, payment_method, idempotency_key } = req.body;
  const method = payment_method;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const orderResult = await client.query(
      "SELECT id, status, payment_status, shift_id, grand_total, restaurant_id FROM orders WHERE id = $1",
      [orderId]
    );
    if (orderResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
    }

    const order = orderResult.rows[0];
    const restaurantId = order.restaurant_id;
    const key = idempotency_key || crypto.randomUUID();

    // check idempotency
    const existing = await client.query(
      "SELECT id, amount, method, status, created_at FROM payments WHERE restaurant_id = $1 AND idempotency_key = $2",
      [restaurantId, key]
    );
    if (existing.rows.length > 0) {
      await client.query("ROLLBACK");
      const updatedOrder = await pool.query(
        "SELECT payment_status, grand_total FROM orders WHERE id = $1",
        [orderId]
      );
      return res.status(200).json({
        payment: existing.rows[0],
        order: {
          id: order.id,
          payment_status: updatedOrder.rows[0].payment_status,
          grand_total: updatedOrder.rows[0].grand_total,
        },
        message: "payment already recorded (idempotent)",
      });
    }

    const paymentResult = await client.query(
      `INSERT INTO payments (restaurant_id, order_id, shift_id, method, amount, idempotency_key, received_by, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'captured')
       RETURNING id, amount, method, status, created_at`,
      [restaurantId, orderId, order.shift_id, method, amount, key, req.user ? req.user.sub : null]
    );

    await client.query("COMMIT");

    const updatedOrder = await pool.query(
      "SELECT payment_status, grand_total FROM orders WHERE id = $1",
      [orderId]
    );

    res.json({
      payment: paymentResult.rows[0],
      order: {
        id: order.id,
        payment_status: updatedOrder.rows[0].payment_status,
        grand_total: updatedOrder.rows[0].grand_total,
      },
      message: "payment recorded",
    });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  } finally {
    client.release();
  }
}

/**
 * GET /api/orders/:id/payments - Get all payments for an order
 */
async function getPayments(req, res) {
  const { id: orderId } = req.params;

  const result = await pool.query(
    `SELECT id, amount, method, status, created_at FROM payments WHERE order_id = $1 ORDER BY created_at DESC`,
    [orderId]
  );

  res.json({ payments: result.rows });
}

/**
 * POST /api/orders/:id/refund - Create a refund
 */
async function createRefund(req, res) {
  const { id: orderId } = req.params;
  const { amount, reason } = req.body;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const orderResult = await client.query(
      "SELECT id, status, payment_status, grand_total, restaurant_id FROM orders WHERE id = $1",
      [orderId]
    );
    if (orderResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
    }

    const order = orderResult.rows[0];

    const refundResult = await client.query(
      `INSERT INTO refunds (restaurant_id, order_id, amount, refund_method, reason_code, notes, requested_by, status)
       VALUES ($1, $2, $3, 'original', 'other', $4, $5, 'pending')
       RETURNING id, amount, reason_code, notes, status, created_at`,
      [order.restaurant_id, orderId, amount, reason || null, req.user ? req.user.sub : null]
    );

    await client.query("COMMIT");

    res.status(201).json({
      refund: refundResult.rows[0],
      order: {
        id: order.id,
        payment_status: order.payment_status,
        grand_total: order.grand_total,
      },
      message: "refund created: pending approval",
    });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  } finally {
    client.release();
  }
}

/**
 * GET /api/refunds - List all refunds with optional filters
 */
async function listRefunds(req, res) {
  const { status, from, to } = req.query;
  const params = [];
  let paramCount = 0;
  let query = `SELECT id, order_id, amount, refund_method, reason_code, notes, status, created_at FROM refunds`;

  if (status) {
    paramCount++;
    query += ` WHERE status = $${paramCount}`;
    params.push(status);
  }
  if (from) {
    paramCount++;
    query += paramCount > 1 ? ` AND created_at >= to_timestamp($${paramCount})` : ` WHERE created_at >= to_timestamp($${paramCount})`;
    params.push(from);
  }
  if (to) {
    paramCount++;
    query += paramCount > 1 ? ` AND created_at <= to_timestamp($${paramCount})` : ` AND created_at <= to_timestamp($${paramCount})`;
    params.push(to);
  }

  query += ` ORDER BY created_at DESC`;

  const result = await pool.query(query, params);
  res.json({ refunds: result.rows });
}

/**
 * PATCH /api/refunds/:id/approve - Approve or reject a refund
 */
async function approveRefund(req, res) {
  const { id: refundId } = req.params;
  const { approved } = req.body;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const refundResult = await client.query(
      "SELECT id, order_id, amount, status FROM refunds WHERE id = $1",
      [refundId]
    );
    if (refundResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "refund not found" } });
    }

    const refund = refundResult.rows[0];
    if (refund.status !== "pending") {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: { code: "conflict", message: "refund already processed" } });
    }

    const newStatus = approved ? "approved" : "rejected";

    if (approved) {
      await client.query(
        "UPDATE refunds SET status = $1, approved_by = $2, approved_at = now() WHERE id = $3",
        [newStatus, req.user ? req.user.sub : null, refundId]
      );
    } else {
      await client.query(
        "UPDATE refunds SET status = $1 WHERE id = $2",
        [newStatus, refundId]
      );
    }

    await client.query("COMMIT");

    res.json({
      refund: { id: refund.id, status: newStatus },
      order: { id: refund.order_id },
      message: approved ? "refund approved" : "refund rejected",
    });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  } finally {
    client.release();
  }
}

module.exports = { addPayment, getPayments, createRefund, listRefunds, approveRefund };
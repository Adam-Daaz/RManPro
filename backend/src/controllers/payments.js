"use strict";

const { pool } = require("../db/pool");

/**
 * POST /api/orders/:id/payments - Add a payment to an order
 * Body: { amount, payment_method, idempotency_key }
 * Returns: payment record + updated order payment_status
 */
async function addPayment(req, res) {
  const { id: orderId } = req.params;
  const { amount, payment_method, idempotency_key } = req.body;

  if (!amount || !payment_method) {
    return res.status(400).json({
      error: { code: "validation_error", message: "amount and payment_method are required" },
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Check order exists and can receive payments
    const orderResult = await client.query(
      "SELECT id, status, payment_status, shift_id, grand_total FROM orders WHERE id = $1",
      [orderId]
    );
    if (orderResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
    }

    const order = orderResult.rows[0];

    // Check shift is open (unless order is delivery)
    if (order.shift_id && order.order_type !== 'delivery') {
      const shiftResult = await client.query(
        "SELECT status FROM shifts WHERE id = $1",
        [order.shift_id]
      );
      if (shiftResult.rows.length === 0 || shiftResult.rows[0].status !== 'open') {
        await client.query("ROLLBACK");
        return res.status(409).json({
          error: { code: "shift_not_open", message: "no open shift for this order" },
        });
      }
    }

    // Check idempotency key
    if (idempotency_key) {
      const existing = await client.query(
        "SELECT id FROM idempotency_keys WHERE scope = 'order_payment' AND key = $1",
        [idempotency_key]
      );
      if (existing.rows.length > 0) {
        await client.query("ROLLBACK");
        return res.status(200).json({
          payment: {
            id: existing.rows[0].id,
            amount: order.grand_total,
            payment_method: existing.response?.payment_method || payment_method,
            status: "completed",
          },
          order: {
            id: order.id,
            payment_status: order.payment_status,
            grand_total: order.grand_total,
          },
          message: "payment already recorded (idempotent)",
        });
      }
      // Insert idempotency key
      await client.query(
        `INSERT INTO idempotency_keys (scope, key, response)
         VALUES ('order_payment', $1, $2)`,
        [idempotency_key, JSON.stringify({ payment_method })]
      );
    }

    // Add payment record
    const paymentResult = await client.query(
      `INSERT INTO payments (order_id, amount, payment_method, status)
       VALUES ($1, $2, $3, 'partial')
       RETURNING id, amount, payment_method, status, created_at`,
      [orderId, Number(amount), payment_method]
    );
    const payment = paymentResult.rows[0];

    // Recalculate order payment status
    const paymentsResult = await client.query(
      `SELECT sum(amount) as total_amount, count(*) as payment_count, array_agg(status) as statuses FROM payments WHERE order_id = $1`,
      [orderId]
    );
    const payments = paymentsResult.rows[0];
    const totalPaid = Number(payments.total_amount || 0);
    const grandTotal = Number(order.grand_total || 0);

    let newPaymentStatus = "partial";
    if (totalPaid >= grandTotal) newPaymentStatus = "paid";
    else if (totalPaid > 0) newPaymentStatus = "partial";

    // Update order payment_status
    await client.query(
      "UPDATE orders SET payment_status = $1, updated_at = now() WHERE id = $2",
      [newPaymentStatus, orderId]
    );

    await client.query("COMMIT");

    res.json({
      payment,
      order: {
        id: order.id,
        status: order.status,
        payment_status: newPaymentStatus,
        grand_total: order.grand_total,
        total_paid: totalPaid,
      },
      message: `payment recorded: ${newPaymentStatus}`,
    });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({
      error: { code: "internal_error", message: err.message },
    });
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
    `SELECT id, amount, payment_method, status, created_at FROM payments WHERE order_id = $1 ORDER BY created_at DESC`,
    [orderId]
  );

  res.json({ payments: result.rows });
}

/**
 * POST /api/orders/:id/refund - Create a refund
 * Body: { amount, reason, approval_level }
 */
async function createRefund(req, res) {
  const { id: orderId } = req.params;
  const { amount, reason, approval_level } = req.body;

  if (!amount || !reason) {
    return res.status(400).json({
      error: { code: "validation_error", message: "amount and reason are required" },
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Check order and payment
    const orderResult = await client.query(
      "SELECT id, status, payment_status, grand_total FROM orders WHERE id = $1",
      [orderId]
    );
    if (orderResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
    }

    const order = orderResult.rows[0];

    // Determine approval level (simplified rule)
    const requiresManager = order.payment_status === 'paid' && order.grand_total > 100;
    const effectiveApproval = approval_level || (requiresManager ? 'manager' : 'cashier');

    // Add refund record
    const refundResult = await client.query(
      `INSERT INTO refunds (order_id, amount, reason, approval_level, status) VALUES ($1, $2, $3, $4, 'pending') RETURNING id, amount, reason, approval_level, status, created_at`,
      [orderId, Number(amount), reason, effectiveApproval]
    );
    const refund = refundResult.rows[0];

    // Update order payment_status based on current state
    const currentPaid = order.payment_status || 'unpaid';
    let newPaymentStatus = currentPaid;

    if (currentPaid === 'paid') {
      const paymentsResult = await client.query(
        `SELECT sum(amount) as total_amount FROM payments WHERE order_id = $1`,
        [orderId]
      );
      const totalPaid = Number(paymentsResult.rows[0].total_amount || 0);
      const grandTotal = Number(order.grand_total || 0);
      const remaining = grandTotal - totalPaid - Number(amount);
      if (remaining <= 0) newPaymentStatus = 'refunded';
      else if (totalPaid > 0) newPaymentStatus = 'partially_refunded';
      else newPaymentStatus = 'unpaid';
    } else if (currentPaid === 'partially_refunded') {
      const paymentsResult = await client.query(
        `SELECT sum(amount) as total_amount FROM payments WHERE order_id = $1`,
        [orderId]
      );
      const totalPaid = Number(paymentsResult.rows[0].total_amount || 0);
      const grandTotal = Number(order.grand_total || 0);
      const remaining = grandTotal - totalPaid - Number(amount);
      if (remaining <= 0) newPaymentStatus = 'refunded';
      else newPaymentStatus = 'partial';
    }

    await client.query(
      "UPDATE orders SET payment_status = $1, updated_at = now() WHERE id = $2",
      [newPaymentStatus, orderId]
    );

    await client.query("COMMIT");

    res.json({
      refund,
      order: {
        id: order.id,
        payment_status: newPaymentStatus,
        grand_total: order.grand_total,
      },
      message: `refund created: ${effectiveApproval} approval required`,
    });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({
      error: { code: "internal_error", message: err.message },
    });
  } finally {
    client.release();
  }
}

/**
 * GET /api/refunds - List all refunds with optional filters
 */
async function listRefunds(req, res) {
  const { status, from, to } = req.query;
  let query = `SELECT id, order_id, amount, reason, approval_level, status, created_at FROM refunds`;
  const params = [];
  let paramCount = 0;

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
  const { approved } = req.body; // true/false

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Get refund details
    const refundResult = await client.query(
      "SELECT id, order_id, amount, status, approval_level FROM refunds WHERE id = $1",
      [refundId]
    );
    if (refundResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "refund not found" } });
    }

    const refund = refundResult.rows[0];

    // Update refund status
    const newStatus = approved ? 'accepted' : 'rejected';
    await client.query(
      "UPDATE refunds SET status = $1, approved_at = now() WHERE id = $2",
      [newStatus, refundId]
    );

    // If accepted, update order payment status
    let updatedOrderPaymentStatus = null;
    if (approved) {
      const orderResult = await client.query(
        "SELECT id, payment_status, grand_total FROM orders WHERE id = $1",
        [refund.order_id]
      );
      if (orderResult.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
      }

      const order = orderResult.rows[0];
      const currentPaid = order.payment_status || 'unpaid';
      let computedNewStatus = currentPaid;

      if (currentPaid === 'partially_refunded' || currentPaid === 'paid') {
        const paymentsResult = await client.query(
          `SELECT sum(amount) as total_amount FROM payments WHERE order_id = $1`,
          [refund.order_id]
        );
        const totalPaid = Number(paymentsResult.rows[0].total_amount || 0);
        const grandTotal = Number(order.grand_total || 0);
        const remaining = grandTotal - totalPaid - Number(refund.amount);
        if (remaining <= 0) computedNewStatus = 'refunded';
        else if (totalPaid > 0 && remaining > 0) computedNewStatus = 'partial';
      }

      await client.query(
        "UPDATE orders SET payment_status = $1, updated_at = now() WHERE id = $2",
        [computedNewStatus, refund.order_id]
      );

      updatedOrderPaymentStatus = computedNewStatus;
    }

    await client.query("COMMIT");

    res.json({
      refund: { ...refund, status: newStatus },
      order: { id: refund.order_id, payment_status: updatedOrderPaymentStatus },
      message: approved ? "refund approved" : "refund rejected",
    });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({
      error: { code: "internal_error", message: err.message },
    });
  } finally {
    client.release();
  }
}

module.exports = { addPayment, getPayments, createRefund, listRefunds, approveRefund };
"use strict";

const crypto = require("node:crypto");
const { pool } = require("../db/pool");

/**
 * POST /api/orders/:id/payments - Add a payment to an order
 */
async function addPayment(req, res) {
  const { id: orderId } = req.params;
  const { amount, payment_method, idempotency_key } = req.body;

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
      [restaurantId, orderId, order.shift_id, payment_method, amount, key, req.user ? req.user.sub : null]
    );

    // Auto-deduct inventory based on order items -> inventory_usage mappings.
    // Idempotent: skip deduction if usage transactions already exist for this order
    // (e.g. already deducted on order confirmation), but still report low-stock alerts.
    const already = await client.query(
      `SELECT 1 FROM inventory_transactions
        WHERE restaurant_id = $1 AND order_id = $2 AND type = 'usage' LIMIT 1`,
      [restaurantId, orderId]
    );
    const alreadyDeducted = already.rows.length > 0;

    // Aggregate required quantity per inventory item in one query (matches the
    // DB-side trigger on order confirmation).
    const requiredRes = await client.query(
      `SELECT u.inventory_item_id,
              SUM(u.qty_per_unit * oi.qty) AS qty
         FROM order_items oi
         JOIN inventory_usage u
           ON u.menu_item_id = oi.menu_item_id
          AND u.restaurant_id = $1
        WHERE oi.order_id = $2
          AND oi.menu_item_id IS NOT NULL
          AND oi.status <> 'cancelled'
        GROUP BY u.inventory_item_id`,
      [restaurantId, orderId]
    );

    const lowStockAlerts = [];
    for (const row of requiredRes.rows) {
      const invItemId = row.inventory_item_id;
      const qty = Number(row.qty);
      if (!Number.isFinite(qty) || qty <= 0) continue;

      const itemRes = await client.query(
        `SELECT id, quantity, min_quantity, name, unit
           FROM inventory_items
          WHERE id = $1 AND restaurant_id = $2 AND is_active = TRUE
          FOR UPDATE`,
        [invItemId, restaurantId]
      );
      if (itemRes.rows.length === 0) continue;
      const item = itemRes.rows[0];

      if (!alreadyDeducted) {
        const newQty = Number(item.quantity) - qty;
        await client.query(
          `UPDATE inventory_items SET quantity = $1 WHERE id = $2`,
          [newQty, invItemId]
        );
        await client.query(
          `INSERT INTO inventory_transactions
             (restaurant_id, inventory_item_id, type, qty_change, qty_after, order_id, staff_id, note, idempotency_key)
           VALUES ($1, $2, 'usage', $3, $4, $5, $6, $7, $8)
           ON CONFLICT (restaurant_id, idempotency_key) DO NOTHING`,
          [
            restaurantId,
            invItemId,
            -qty,
            newQty,
            orderId,
            req.user ? req.user.sub : null,
            "auto-deduct on payment",
            `order-usage-${orderId}-${invItemId}`,
          ]
        );
        if (newQty <= Number(item.min_quantity)) {
          lowStockAlerts.push({
            id: item.id,
            name: item.name,
            unit: item.unit,
            current_stock: newQty,
            minimum_stock: item.min_quantity,
          });
        }
      } else if (Number(item.quantity) <= Number(item.min_quantity)) {
        lowStockAlerts.push({
          id: item.id,
          name: item.name,
          unit: item.unit,
          current_stock: item.quantity,
          minimum_stock: item.min_quantity,
        });
      }
    }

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
      low_stock_alerts: lowStockAlerts,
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
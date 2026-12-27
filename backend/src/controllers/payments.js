"use strict";

const { handleError } = require("../lib/http-error");

const crypto = require("node:crypto");
const { pool } = require("../db/pool");
const { recordAudit } = require("../lib/audit");
const { resolveShiftId } = require("../lib/current-shift");
const { notifyLowStock } = require("../services/alerts");

/**
 * POST /api/orders/:id/payments - Add a payment to an order
 */
async function addPayment(req, res) {
  const { id: orderId } = req.params;
  const { amount, payment_method, idempotency_key } = req.body;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // FOR UPDATE serialises concurrent payments on the same order so the
    // remaining-balance check below cannot be raced by two devices.
    const orderResult = await client.query(
      "SELECT id, status, payment_status, shift_id, grand_total, restaurant_id, branch_id FROM orders WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
      [orderId, req.restaurant_id]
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
        "SELECT payment_status, grand_total FROM orders WHERE id = $1 AND restaurant_id = $2",
        [orderId, req.restaurant_id]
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

    // Never take more than what is still owed on the order.
    const paidResult = await client.query(
      "SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE order_id = $1 AND restaurant_id = $2",
      [orderId, restaurantId]
    );
    const remaining = Number(order.grand_total) - Number(paidResult.rows[0].paid);
    if (Number(amount) > remaining + 0.005) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        error: {
          code: "overpayment",
          message: `payment exceeds the remaining balance (${remaining.toFixed(2)})`,
          remaining,
        },
      });
    }

    const shiftId = await resolveShiftId(
      client,
      restaurantId,
      req.user ? req.user.sub : null,
      order.shift_id
    );

    const paymentResult = await client.query(
      `INSERT INTO payments (restaurant_id, order_id, shift_id, method, amount, idempotency_key, received_by, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'captured')
       RETURNING id, amount, method, status, created_at`,
      [restaurantId, orderId, shiftId, payment_method, amount, key, req.user ? req.user.sub : null]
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
      `WITH RECURSIVE req AS (
         SELECT oi.menu_item_id AS node,
                u.inventory_item_id,
                u.sub_menu_item_id,
                u.qty_per_unit * oi.qty AS qty,
                ARRAY[oi.menu_item_id] AS path
           FROM order_items oi
           JOIN inventory_usage u
             ON u.menu_item_id = oi.menu_item_id
            AND u.restaurant_id = $1
          WHERE oi.order_id = $2
            AND oi.menu_item_id IS NOT NULL
            AND oi.status <> 'cancelled'
         UNION ALL
         SELECT u.menu_item_id,
                u.inventory_item_id,
                u.sub_menu_item_id,
                r.qty * u.qty_per_unit,
                r.path || u.menu_item_id
           FROM req r
           JOIN inventory_usage u
             ON u.menu_item_id = r.sub_menu_item_id
            AND u.restaurant_id = $1
          WHERE r.sub_menu_item_id IS NOT NULL
            AND NOT (u.menu_item_id = ANY(r.path))
       )
       SELECT inventory_item_id, SUM(qty) AS qty
         FROM req
        WHERE inventory_item_id IS NOT NULL
        GROUP BY inventory_item_id`,
      [restaurantId, orderId]
    );

    // The order branch holds the stock. Fall back to the staff branch, then
    // the default branch, for older orders that have no branch.
    let stockBranchId = order.branch_id;
    if (!stockBranchId && req.user && req.user.sub) {
      const staff = await client.query(
        "SELECT branch_id FROM staff WHERE id = $1 AND restaurant_id = $2",
        [req.user.sub, restaurantId]
      );
      stockBranchId = staff.rows[0] ? staff.rows[0].branch_id : null;
    }
    if (!stockBranchId) {
      const def = await client.query("SELECT inventory_default_branch_id($1) AS id", [restaurantId]);
      stockBranchId = def.rows[0].id;
    }

    const lowStockAlerts = [];
    for (const row of requiredRes.rows) {
      const invItemId = row.inventory_item_id;
      const qty = Number(row.qty);
      if (!Number.isFinite(qty) || qty <= 0) continue;

      const itemRes = await client.query(
        `SELECT id, name, unit
           FROM inventory_items
          WHERE id = $1 AND restaurant_id = $2 AND is_active = TRUE`,
        [invItemId, restaurantId]
      );
      if (itemRes.rows.length === 0) continue;
      const item = itemRes.rows[0];

      await client.query(
        `INSERT INTO inventory_stock (restaurant_id, inventory_item_id, branch_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (restaurant_id, inventory_item_id, branch_id) DO NOTHING`,
        [restaurantId, invItemId, stockBranchId]
      );
      const stockRes = await client.query(
        `SELECT quantity, min_quantity
           FROM inventory_stock
          WHERE restaurant_id = $1 AND inventory_item_id = $2 AND branch_id = $3
          FOR UPDATE`,
        [restaurantId, invItemId, stockBranchId]
      );
      const stock = stockRes.rows[0];
      let currentQty = Number(stock.quantity);
      const minQty = Number(stock.min_quantity);

      if (!alreadyDeducted) {
        const newQty = currentQty - qty;
        await client.query(
          `UPDATE inventory_stock SET quantity = $1, updated_at = now()
            WHERE inventory_item_id = $2 AND branch_id = $3 AND restaurant_id = $4`,
          [newQty, invItemId, stockBranchId, restaurantId]
        );
        await client.query(
          `INSERT INTO inventory_transactions
             (restaurant_id, inventory_item_id, type, qty_change, qty_after, order_id, staff_id, note, idempotency_key, branch_id)
           VALUES ($1, $2, 'usage', $3, $4, $5, $6, $7, $8, $9)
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
            stockBranchId,
          ]
        );
        currentQty = newQty;
      }
      if (currentQty <= minQty) {
        lowStockAlerts.push({
          id: item.id,
          name: item.name,
          unit: item.unit,
          current_stock: currentQty,
          minimum_stock: minQty,
          branch_id: stockBranchId,
        });
      }
    }

    try {
      await recordAudit(client, {
        restaurant_id: restaurantId,
        user: req.user,
        action: "payment.captured",
        entity_type: "payment",
        entity_id: paymentResult.rows[0].id,
        details: {
          order_id: orderId,
          amount: Number(amount),
          method: payment_method,
        },
      });
    } catch (e) {
      /* audit is best-effort */
    }

    await client.query("COMMIT");

    // Idempotent loyalty accrual on payment capture (only when fully paid).
    try {
      if (Number(amount) >= remaining - 0.005) {
        const { accrueLoyaltyForOrder } = require("./orders");
        accrueLoyaltyForOrder(req.restaurant_id, orderId).catch(() => {});
      }
    } catch (e) {
      // best-effort
    }

    // The sale is committed; a mail problem must not undo it.
    if (lowStockAlerts.length) {
      notifyLowStock(req.restaurant_id, lowStockAlerts).catch(() => {});
    }

    const updatedOrder = await pool.query(
      "SELECT payment_status, grand_total FROM orders WHERE id = $1 AND restaurant_id = $2",
      [orderId, req.restaurant_id]
    );

    // Real-time sync: tell kitchen screens that payment status changed.
    try {
      const { fanout } = require("../ws/fanout");
      fanout.publish(`restaurant:${restaurantId}`, {
        type: "order:payment",
        orderId,
        payment_status: updatedOrder.rows[0].payment_status,
        restaurant_id: restaurantId,
      });
    } catch (e) {
      // WebSocket broadcast is optional; ignore.
    }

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
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

/**
 * GET /api/orders/:id/payments - Get all payments for an order
 */
async function getPayments(req, res) {
  const { id: orderId } = req.params;

  const orderResult = await pool.query(
    "SELECT 1 FROM orders WHERE id = $1 AND restaurant_id = $2",
    [orderId, req.restaurant_id]
  );
  if (orderResult.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
  }

  const result = await pool.query(
    `SELECT id, amount, method, status, created_at
       FROM payments
      WHERE order_id = $1 AND restaurant_id = $2
      ORDER BY created_at DESC`,
    [orderId, req.restaurant_id]
  );

  res.json({ payments: result.rows });
}

/**
 * POST /api/orders/:id/refund - Create a refund
 */
async function createRefund(req, res) {
  const { id: orderId } = req.params;
  const {
    amount,
    reason,
    reason_code: reasonCode = "other",
    refund_method: refundMethod = "original",
    payment_id: paymentId,
  } = req.body;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // FOR UPDATE serialises concurrent refunds on the same order, so the
    // "amount paid minus refunded" check cannot be raced.
    const orderResult = await client.query(
      "SELECT id, status, payment_status, grand_total, restaurant_id, shift_id FROM orders WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
      [orderId, req.restaurant_id]
    );
    if (orderResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
    }

    const order = orderResult.rows[0];

    const paidResult = await client.query(
      "SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE order_id = $1 AND restaurant_id = $2",
      [orderId, req.restaurant_id]
    );
    const refundedResult = await client.query(
      `SELECT COALESCE(SUM(amount), 0) AS refunded
         FROM refunds
        WHERE order_id = $1 AND restaurant_id = $2 AND status <> 'rejected'`,
      [orderId, req.restaurant_id]
    );
    const paid = Number(paidResult.rows[0].paid);
    const refundable = paid - Number(refundedResult.rows[0].refunded);

    if (paid <= 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        error: { code: "no_payment", message: "order has no captured payment to refund" },
      });
    }
    if (Number(amount) > refundable) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        error: {
          code: "validation_error",
          message: `refund exceeds refundable amount (${refundable.toFixed(2)})`,
        },
      });
    }

    // Per-role ceiling: a cashier may hand back small amounts on the spot, but
    // anything above REFUND_CASHIER_LIMIT needs a manager to create (and then
    // a different manager/admin to approve). Managers and admins are uncapped.
    // A misconfigured limit must fall back to the safe ceiling, never to "no
    // limit": `Number("abc")` is NaN and would otherwise disable the check.
    const configuredLimit = Number(process.env.REFUND_CASHIER_LIMIT);
    const cashierLimit =
      Number.isFinite(configuredLimit) && configuredLimit >= 0 ? configuredLimit : 200;
    if (req.user && req.user.role === "cashier" && Number(amount) > cashierLimit) {
      await client.query("ROLLBACK");
      return res.status(403).json({
        error: {
          code: "refund_above_limit",
          message: `refund above ${cashierLimit.toFixed(2)} requires a manager`,
        },
      });
    }

    if (paymentId) {
      const paymentCheck = await client.query(
        "SELECT 1 FROM payments WHERE id = $1 AND order_id = $2 AND restaurant_id = $3",
        [paymentId, orderId, req.restaurant_id]
      );
      if (paymentCheck.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: { code: "validation_error", message: "payment does not belong to this order" },
        });
      }
    }

    // Cash leaves the drawer that is open now, even when the order came from
    // an earlier shift; original_shift_id keeps the sale-side reference.
    // Prefer the requesting user's own open drawer, then any open drawer.
    let shiftResult = await client.query(
      "SELECT id FROM shifts WHERE restaurant_id = $1 AND staff_id = $2 AND status = 'open' LIMIT 1",
      [req.restaurant_id, req.user ? req.user.sub : null]
    );
    if (shiftResult.rows.length === 0) {
      shiftResult = await client.query(
        "SELECT id FROM shifts WHERE restaurant_id = $1 AND status = 'open' ORDER BY opened_at DESC LIMIT 1",
        [req.restaurant_id]
      );
    }
    const currentShiftId = shiftResult.rows[0]?.id || null;

    const refundResult = await client.query(
      `INSERT INTO refunds (restaurant_id, order_id, amount, refund_method, reason_code, notes, requested_by, status, payment_id, shift_id, original_shift_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8, $9, $10)
       RETURNING id, amount, refund_method, reason_code, notes, status, created_at`,
      [
        order.restaurant_id,
        orderId,
        amount,
        refundMethod,
        reasonCode,
        reason || null,
        req.user ? req.user.sub : null,
        paymentId || null,
        currentShiftId,
        order.shift_id || null,
      ]
    );

    await recordAudit(client, {
      restaurant_id: req.restaurant_id,
      user: req.user,
      action: "refund.created",
      entity_type: "refund",
      entity_id: refundResult.rows[0].id,
      details: {
        order_id: orderId,
        amount: Number(amount),
        reason_code: reasonCode,
        reason: reason || null,
        refund_method: refundMethod,
        shift_id: currentShiftId,
        status: "pending",
      },
    });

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
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

/**
 * GET /api/refunds - List all refunds with optional filters
 */
async function listRefunds(req, res) {
  const { status, from, to } = req.query;
  const params = [req.restaurant_id];
  let query = `SELECT id, order_id, amount, refund_method, reason_code, notes, status, created_at
                 FROM refunds
                WHERE restaurant_id = $1`;

  if (status) {
    params.push(status);
    query += ` AND status = $${params.length}`;
  }
  if (from) {
    params.push(from);
    query += ` AND created_at >= to_timestamp($${params.length})`;
  }
  if (to) {
    params.push(to);
    query += ` AND created_at <= to_timestamp($${params.length})`;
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
      "SELECT id, order_id, amount, status, requested_by FROM refunds WHERE id = $1 AND restaurant_id = $2",
      [refundId, req.restaurant_id]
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

    // Separation of duties: the requester cannot clear their own refund.
    // An admin keeps a documented override for single-operator deployments.
    const requesterId = refund.requested_by;
    if (requesterId && requesterId === req.user.sub && req.user.role !== "admin") {
      await client.query("ROLLBACK");
      return res.status(403).json({
        error: {
          code: "forbidden",
          message: "refund must be approved by a different user",
        },
      });
    }

    const newStatus = approved ? "approved" : "rejected";

    if (approved) {
      await client.query(
        "UPDATE refunds SET status = $1, approved_by = $2, approved_at = now() WHERE id = $3 AND restaurant_id = $4",
        [newStatus, req.user ? req.user.sub : null, refundId, req.restaurant_id]
      );
    } else {
      await client.query(
        "UPDATE refunds SET status = $1 WHERE id = $2 AND restaurant_id = $3",
        [newStatus, refundId, req.restaurant_id]
      );
    }

    await recordAudit(client, {
      restaurant_id: req.restaurant_id,
      user: req.user,
      action: approved ? "refund.approved" : "refund.rejected",
      entity_type: "refund",
      entity_id: refundId,
      details: {
        order_id: refund.order_id,
        amount: Number(refund.amount),
        requested_by: refund.requested_by,
        status: newStatus,
      },
    });

    await client.query("COMMIT");

    res.json({
      refund: { id: refund.id, status: newStatus },
      order: { id: refund.order_id },
      message: approved ? "refund approved" : "refund rejected",
    });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

module.exports = { addPayment, getPayments, createRefund, listRefunds, approveRefund };
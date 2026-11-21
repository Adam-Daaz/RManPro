"use strict";

const { pool } = require("../db/pool");

/**
 * POST /api/orders/:id/splits - Divide order into splits by amount or items
 * Body: { label, type, amount_or_item_ids }
 * type: "amount" | "item"
 * returns: split record + updated order
 */
async function createSplit(req, res) {
  const { id: orderId } = req.params;
  const { label, type, amount_or_item_ids } = req.body;

  if (!label) {
    return res.status(400).json({
      error: { code: "validation_error", message: "label is required" },
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Check order exists and is not paid
    const orderResult = await client.query(
      "SELECT id, status, payment_status, grand_total FROM orders WHERE id = $1",
      [orderId]
    );
    if (orderResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
    }

    const order = orderResult.rows[0];
    if (order.payment_status === 'paid') {
      await client.query("ROLLBACK");
      return res.status(409).json({
        error: { code: "order_paid", message: "cannot split a paid order" },
      });
    }

    let splitData;
    if (type === 'amount') {
      // Divide by specified amounts
      const { amounts } = amount_or_item_ids; // { amounts: [num1, num2, ...] }
      if (!amounts || !Array.isArray(amounts) || amounts.length === 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: { code: "validation_error", message: "amounts array is required for amount-type split" },
        });
      }
      const totalAmount = amounts.reduce((sum, a) => sum + Number(a), 0);
      if (totalAmount > Number(order.grand_total)) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: { code: "validation_error", message: "split total exceeds order total" },
        });
      }

      // Create the split
      const result = await client.query(
        `INSERT INTO order_splits (restaurant_id, order_id, label, amount_due, status)
         VALUES ((SELECT restaurant_id FROM orders WHERE id = $1), $1, $2, $3, 'open')
         RETURNING *`,
        [orderId, label, totalAmount]
      );
      splitData = result.rows[0];
    } else if (type === 'item') {
      // Divide by items - item_ids array
      const { item_ids } = amount_or_item_ids; // { item_ids: [uuid, uuid, ...] }
      if (!item_ids || !Array.isArray(item_ids) || item_ids.length === 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: { code: "validation_error", message: "item_ids array is required for item-type split" },
        });
      }

      // Verify items belong to this order
      const itemsResult = await client.query(
        `SELECT id, price FROM order_items WHERE order_id = $1 AND id = ANY($2)`,
        [orderId, item_ids]
      );
      if (itemsResult.rows.length !== item_ids.length) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: { code: "validation_error", message: "some items do not belong to this order" },
        });
      }

      // Create split
      const result = await client.query(
        `INSERT INTO order_splits (restaurant_id, order_id, label, amount_due, status)
         VALUES ((SELECT restaurant_id FROM orders WHERE id = $1), $1, $2, 0, 'open')
         RETURNING *`,
        [orderId, label]
      );
      splitData = result.rows[0];
    } else {
      await client.query("ROLLBACK");
      return res.status(400).json({
        error: { code: "validation_error", message: "invalid split type, use 'amount' or 'item'" },
      });
    }

    await client.query("COMMIT");

    res.json({
      split: splitData,
      order: {
        id: order.id,
        status: order.status,
        payment_status: order.payment_status,
        grand_total: order.grand_total,
      },
      message: `split created: ${label}`,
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
 * GET /api/orders/:id/splits - List all splits for an order
 */
async function listSplits(req, res) {
  const { id: orderId } = req.params;

  const result = await pool.query(
    `SELECT id, label, amount_due, status, payment_id, paid_at, void_reason, created_at
       FROM order_splits WHERE order_id = $1
      ORDER BY created_at DESC`,
    [orderId]
  );

  res.json({ splits: result.rows });
}

/**
 * POST /api/orders/:id/splits/:splitId/pay - Pay a specific split
 * Body: { amount, payment_method }
 */
async function paySplit(req, res) {
  const { id: orderId, splitId } = req.params;
  const { amount } = req.body;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Check split exists and is open
    const splitResult = await client.query(
      "SELECT id, order_id, amount_due, status, payment_id, paid_at FROM order_splits WHERE id = $1",
      [splitId]
    );
    if (splitResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "split not found" } });
    }

    const split = splitResult.rows[0];
    if (split.status !== 'open') {
      await client.query("ROLLBACK");
      return res.status(409).json({
        error: { code: "split_already_processed", message: "split is already paid/void" },
      });
    }

    const orderResult = await client.query(
      "SELECT id, status, payment_status, grand_total FROM orders WHERE id = $1",
      [orderId]
    );
    if (orderResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
    }

    const order = orderResult.rows[0];

    // Record payment
    const paymentAmount = Number(amount) || Number(split.amount_due);

    const paymentResult = await client.query(
      `INSERT INTO payments (order_id, amount, payment_method, status)
       VALUES ($1, $2, 'cash', 'partial')
       RETURNING id, amount, payment_method, status, created_at`,
      [orderId, paymentAmount]
    );
    const payment = paymentResult.rows[0];

    // Update split status
    await client.query(
      "UPDATE order_splits SET status = 'paid', payment_id = $1, paid_at = now() WHERE id = $2",
      [payment.id, splitId]
    );

    // Recalculate order payment status
    const paymentsResult = await client.query(
      `SELECT sum(amount) as total_amount FROM payments WHERE order_id = $1`,
      [orderId]
    );
    const totalPaid = Number(paymentsResult.rows[0].total_amount || 0);
    const grandTotal = Number(order.grand_total || 0);

    let newPaymentStatus = "partial";
    if (totalPaid >= grandTotal) newPaymentStatus = "paid";
    else if (totalPaid > 0) newPaymentStatus = "partial";

    await client.query(
      "UPDATE orders SET payment_status = $1, updated_at = now() WHERE id = $2",
      [newPaymentStatus, orderId]
    );

    await client.query("COMMIT");

    res.json({
      split: { ...split, status: 'paid', payment_id: payment.id },
      payment,
      order: {
        id: order.id,
        payment_status: newPaymentStatus,
        grand_total: order.grand_total,
        total_paid: totalPaid,
      },
      message: `split paid: ${newPaymentStatus}`,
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
 * DELETE /api/orders/:id/splits/:splitId - Cancel a split before payment
 */
async function cancelSplit(req, res) {
  const { id: splitId } = req.params;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Check split exists and is open
    const splitResult = await client.query(
      "SELECT id, order_id, amount_due, status, payment_id, paid_at FROM order_splits WHERE id = $1",
      [splitId]
    );
    if (splitResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "split not found" } });
    }

    const split = splitResult.rows[0];
    if (split.status !== 'open') {
      await client.query("ROLLBACK");
      return res.status(409).json({
        error: { code: "split_already_processed", message: "split is already paid/void" },
      });
    }

    // Mark split as void
    await client.query(
      "UPDATE order_splits SET status = 'void', void_reason = 'cancelled by user', updated_at = now() WHERE id = $1",
      [splitId]
    );

    await client.query("COMMIT");

    res.json({
      split: { ...split, status: 'void', void_reason: 'cancelled by user' },
      message: "split cancelled",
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

module.exports = { createSplit, listSplits, paySplit, cancelSplit };
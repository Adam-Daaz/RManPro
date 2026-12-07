"use strict";

const crypto = require("node:crypto");
const { pool } = require("../db/pool");

/**
 * POST /api/orders/:id/splits - Divide order into splits by amount or items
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

    const orderResult = await client.query(
      "SELECT id, status, payment_status, grand_total, restaurant_id FROM orders WHERE id = $1 AND restaurant_id = $2",
      [orderId, req.restaurant_id]
    );
    if (orderResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
    }

    const order = orderResult.rows[0];
    if (order.payment_status === "paid") {
      await client.query("ROLLBACK");
      return res.status(409).json({
        error: { code: "order_paid", message: "cannot split a paid order" },
      });
    }

    let amountDue = 0;

    if (type === "amount") {
      const { amounts } = amount_or_item_ids || {};
      if (!amounts || !Array.isArray(amounts) || amounts.length === 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: { code: "validation_error", message: "amounts array is required for amount-type split" },
        });
      }
      amountDue = amounts.reduce((sum, a) => sum + Number(a), 0);
      if (amountDue > Number(order.grand_total)) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: { code: "validation_error", message: "split total exceeds order total" },
        });
      }
    } else if (type === "item") {
      const { item_ids } = amount_or_item_ids || {};
      if (!item_ids || !Array.isArray(item_ids) || item_ids.length === 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: { code: "validation_error", message: "item_ids array is required for item-type split" },
        });
      }

      // A split amount is what the guest pays for those items, so it includes
      // VAT: `line_total` alone is the net part for an inclusive restaurant and
      // the split would quietly leave the tax unpaid.
      const itemsResult = await client.query(
        `SELECT id, ROUND(line_total + line_tax_amount, 2) AS line_gross
           FROM order_items WHERE order_id = $1 AND restaurant_id = $3 AND id = ANY($2::uuid[])`,
        [orderId, item_ids, req.restaurant_id]
      );
      if (itemsResult.rows.length !== item_ids.length) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: { code: "validation_error", message: "some items do not belong to this order" },
        });
      }
      amountDue = itemsResult.rows.reduce((sum, r) => sum + Number(r.line_gross || 0), 0);
    } else {
      await client.query("ROLLBACK");
      return res.status(400).json({
        error: { code: "validation_error", message: "invalid split type, use 'amount' or 'item'" },
      });
    }

    const result = await client.query(
      `INSERT INTO order_splits (restaurant_id, order_id, label, amount_due, status)
       VALUES ($1, $2, $3, $4, 'open')
       RETURNING id, restaurant_id, order_id, label, amount_due, status, created_at`,
      [order.restaurant_id, orderId, label, amountDue]
    );
    const splitData = result.rows[0];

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
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  } finally {
    client.release();
  }
}

/**
 * GET /api/orders/:id/splits - List all splits for an order
 */
async function listSplits(req, res) {
  const { id: orderId } = req.params;

  const orderResult = await pool.query(
    "SELECT 1 FROM orders WHERE id = $1 AND restaurant_id = $2",
    [orderId, req.restaurant_id]
  );
  if (orderResult.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
  }

  const result = await pool.query(
    `SELECT id, label, amount_due, status, payment_id, paid_at, void_reason, created_at
       FROM order_splits WHERE order_id = $1 AND restaurant_id = $2
      ORDER BY created_at DESC`,
    [orderId, req.restaurant_id]
  );

  res.json({ splits: result.rows });
}

/**
 * POST /api/orders/:id/splits/:splitId/pay - Pay a specific split
 */
async function paySplit(req, res) {
  const { id: orderId, splitId } = req.params;
  const { amount, payment_method } = req.body;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const splitResult = await client.query(
      "SELECT id, order_id, amount_due, status, payment_id, paid_at FROM order_splits WHERE id = $1 AND order_id = $2 AND restaurant_id = $3",
      [splitId, orderId, req.restaurant_id]
    );
    if (splitResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "split not found" } });
    }

    const split = splitResult.rows[0];
    if (split.status !== "open") {
      await client.query("ROLLBACK");
      return res.status(409).json({
        error: { code: "split_already_processed", message: "split is already paid/void" },
      });
    }

    const orderResult = await client.query(
      "SELECT id, status, payment_status, grand_total, restaurant_id FROM orders WHERE id = $1 AND restaurant_id = $2",
      [orderId, req.restaurant_id]
    );
    if (orderResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
    }

    const order = orderResult.rows[0];
    const paymentAmount = Number(amount) || Number(split.amount_due);
    const method = payment_method || "cash";
    const key = crypto.randomUUID();

    const paymentResult = await client.query(
      `INSERT INTO payments (restaurant_id, order_id, amount, method, status, idempotency_key, received_by)
       VALUES ($1, $2, $3, $4, 'captured', $5, $6)
       RETURNING id, amount, method, status, created_at`,
      [order.restaurant_id, orderId, paymentAmount, method, key, req.user ? req.user.sub : null]
    );
    const payment = paymentResult.rows[0];

    await client.query(
      "UPDATE order_splits SET status = 'paid', payment_id = $1, paid_at = now() WHERE id = $2 AND restaurant_id = $3",
      [payment.id, splitId, req.restaurant_id]
    );

    await client.query("SELECT recalc_order_payment_status($1)", [orderId]);

    await client.query("COMMIT");

    const updatedOrder = await pool.query(
      "SELECT payment_status, grand_total FROM orders WHERE id = $1 AND restaurant_id = $2",
      [orderId, req.restaurant_id]
    );

    res.json({
      split: { ...split, status: "paid", payment_id: payment.id },
      payment,
      order: {
        id: order.id,
        payment_status: updatedOrder.rows[0].payment_status,
        grand_total: updatedOrder.rows[0].grand_total,
        total_paid: paymentAmount,
      },
      message: "split paid",
    });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  } finally {
    client.release();
  }
}

/**
 * DELETE /api/orders/:id/splits/:splitId - Cancel a split before payment
 */
async function cancelSplit(req, res) {
  const { id: orderId, splitId } = req.params;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const splitResult = await client.query(
      "SELECT id, order_id, amount_due, status, payment_id, paid_at FROM order_splits WHERE id = $1 AND order_id = $2 AND restaurant_id = $3",
      [splitId, orderId, req.restaurant_id]
    );
    if (splitResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "split not found" } });
    }

    const split = splitResult.rows[0];
    if (split.status !== "open") {
      await client.query("ROLLBACK");
      return res.status(409).json({
        error: { code: "split_already_processed", message: "split is already paid/void" },
      });
    }

    await client.query(
      "UPDATE order_splits SET status = 'void', void_reason = 'cancelled by user', updated_at = now() WHERE id = $1 AND restaurant_id = $2",
      [splitId, req.restaurant_id]
    );

    await client.query("COMMIT");

    res.json({
      split: { ...split, status: "void", void_reason: "cancelled by user" },
      message: "split cancelled",
    });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  } finally {
    client.release();
  }
}

module.exports = { createSplit, listSplits, paySplit, cancelSplit };
"use strict";

const { pool } = require("../db/pool");

// Helper: recalculate order totals (line_total subtotal grand_total)
async function recalculateOrderTotals(orderId) {
  const itemsResult = await pool.query(
    `SELECT id, line_total, discount_amount, tax_amount, modifier_total, split_total
       FROM order_items WHERE order_id = $1`,
    [orderId]
  );
  const items = itemsResult.rows;

  let subtotal = 0;
  let discountTotal = 0;
  let taxTotal = 0;
  let modifierTotal = 0;
  let splitTotal = 0;

  for (const it of items) {
    const lt = Number(it.line_total || 0);
    const da = Number(it.discount_amount || 0);
    const ta = Number(it.tax_amount || 0);
    const mt = Number(it.modifier_total || 0);
    const st = Number(it.split_total || 0);
    subtotal += lt;
    discountTotal += da;
    taxTotal += ta;
    modifierTotal += mt;
    splitTotal += st;
  }

  const grandTotal = subtotal - discountTotal + taxTotal + modifierTotal + splitTotal;

  await pool.query(
    `UPDATE orders SET subtotal = $1, discount_total = $2, tax_amount = $3,
       grand_total = $4, updated_at = now()
     WHERE id = $5`,
    [subtotal, discountTotal, taxTotal, grandTotal, orderId]
  );
}

// Helper: check if order can transition to new status
async function canTransitionOrder(orderId, newStatus) {
  const orderResult = await pool.query(
    "SELECT status FROM orders WHERE id = $1",
    [orderId]
  );
  if (orderResult.rows.length === 0) return { ok: false, message: "order not found" };

  const currentStatus = orderResult.rows[0].status;

  // transition matrix
  const transitions = {
    pending: ["confirmed", "cancelled"],
    confirmed: ["preparing", "cancelled"],
    preparing: ["ready", "cancelled"],
    ready: ["served", "cancelled"],
    served: ["paid", "cancelled"],
    paid: [], // terminal
  };

  const allowed = transitions[currentStatus] || [];
  if (allowed.includes(newStatus)) return { ok: true };
  return {
    ok: false,
    message: `cannot transition from "${currentStatus}" to "${newStatus}"`,
  };
}

// POST /api/orders - Create new order
async function createOrder(req, res) {
  const { table_id, customer_phone, customer_id, items, notes } = req.body;

  if (!table_id || !items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({
      error: { code: "validation_error", message: "table_id and items (non-empty array) are required" },
    });
  }

  // optionally look up or create customer
  let customerRow = null;
  if (customer_id) {
    const cResult = await pool.query(
      "SELECT id, phone FROM customers WHERE id = $1",
      [customer_id]
    );
    if (cResult.rows.length > 0) customerRow = cResult.rows[0];
  }
  if (!customerRow && customer_phone) {
    const phoneResult = await pool.query(
      "SELECT id, phone FROM customers WHERE phone = $1",
      [customer_phone]
    );
    if (phoneResult.rows.length > 0) customerRow = phoneResult.rows[0];
  }
  if (!customerRow && customer_phone) {
    // create new customer
    const newCust = await pool.query(
      `INSERT INTO customers (restaurant_id, phone, loyalty_points)
       VALUES ((SELECT restaurant_id FROM staff WHERE id = (SELECT staff_id FROM shifts WHERE status = 'open' LIMIT 1)), $1, 0)
       RETURNING id, phone`,
      [customer_phone]
    );
    customerRow = newCust.rows[0];
  }

  // start transaction: create order + order_items + update table status
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // create order
    const orderResult = await client.query(
      `INSERT INTO orders (restaurant_id, table_id, customer_id, status, notes, shift_id)
       VALUES ((SELECT restaurant_id FROM staff WHERE id = (SELECT staff_id FROM shifts WHERE status = 'open' LIMIT 1)),
               $1, $2, 'pending', $3, (SELECT shift_id FROM shifts WHERE status = 'open' LIMIT 1))
       RETURNING id, status, subtotal, discount_total, tax_amount, grand_total`,
      [table_id, customer_id || null, notes || null]
    );
    const order = orderResult.rows[0];
    const orderId = order.id;

    // insert order items and deduct inventory
    for (const it of items) {
      const { menu_item_id, quantity, unit_price, split_id } = it;

      // calculate line_total = quantity * unit_price
      const lineTotal = Number(quantity) * Number(unit_price || 0);

      await client.query(
        `INSERT INTO order_items (order_id, menu_item_id, quantity, unit_price, line_total, discount_amount, tax_amount, modifier_total, split_id)
         VALUES ($1, $2, $3, $4, $5, 0, 0, 0, $6)`,
        [orderId, menu_item_id, quantity, unit_price, lineTotal, split_id || null]
      );

      // deduct inventory (trigger should handle this, but we explicitly call the function)
      await client.query(
        `SELECT deduct_inventory_on_confirm($1, $2, $3)`,
        [menu_item_id, quantity, orderId]
      );
    }

    // recalculate totals
    await recalculateOrderTotals(orderId);

    // mark table as occupied (first order on this table)
    await client.query(
      `UPDATE tables SET status = 'occupied' WHERE id = $1 AND status = 'free'`,
      [table_id]
    );

    // broadcast to kitchen WebSocket room
    try {
      const ws = require("../ws/server");
      const room = `kitchen:${orderId}`;
      const payload = {
        type: "order:new",
        orderId,
        status: "pending",
        restaurant_id: order.restaurant_id,
      };
      ws.broadcastToRoom(room, payload);
    } catch (e) {
      // WebSocket not fully initialized yet; ignore
      console.warn("WebSocket broadcast not available yet:", e.message);
    }

    await client.query("COMMIT");

    res.status(201).json({
      order: {
        id: order.id,
        status: order.status,
        table_id,
        customer_id: customer_id || null,
        subtotal: order.subtotal,
        discount_total: order.discount_total,
        tax_amount: order.tax_amount,
        grand_total: order.grand_total,
      },
      message: "order created",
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

// PATCH /api/orders/:id/status - Change order status
async function changeOrderStatus(req, res) {
  const { id } = req.params;
  const { status } = req.body;

  if (!status) {
    return res.status(400).json({
      error: { code: "validation_error", message: "status is required" },
    });
  }

  const transitionCheck = await canTransitionOrder(id, status);
  if (!transitionCheck.ok) {
    return res.status(400).json({
      error: { code: "validation_error", message: transitionCheck.message },
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // update order status
    const orderResult = await client.query(
      "UPDATE orders SET status = $1, updated_at = now() WHERE id = $2 RETURNING *",
      [status, id]
    );

    if (orderResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        error: { code: "not_found", message: "order not found" },
      });
    }

    const order = orderResult.rows[0];

    // if status -> confirmed, recalc totals and broadcast
    if (status === "confirmed") {
      await recalculateOrderTotals(id);

      // broadcast to kitchen
      try {
        const ws = require("../ws/server");
        const room = `kitchen:${id}`;
        const payload = {
          type: "order:confirmed",
          orderId: id,
          status,
          restaurant_id: order.restaurant_id,
        };
        ws.broadcastToRoom(room, payload);
      } catch (e) {
        console.warn("WS broadcast failed:", e.message);
      }
    }

    // if status -> paid, mark table as free
    if (status === "paid") {
      // table will be freed when shift closes; we just note it
    }

    await client.query("COMMIT");

    res.json({
      order: {
        id: order.id,
        status: order.status,
        subtotal: order.subtotal,
        discount_total: order.discount_total,
        tax_amount: order.tax_amount,
        grand_total: order.grand_total,
      },
      message: `order status updated to ${status}`,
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

// PATCH /api/orders/:id/pay - Pay order (add payment record)
async function payOrder(req, res) {
  const { id } = req.params;
  const { amount, payment_method, idempotency_key } = req.body;

  if (!amount || !payment_method) {
    return res.status(400).json({
      error: { code: "validation_error", message: "amount and payment_method are required" },
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // check order status can be paid
    const orderResult = await client.query("SELECT status, grand_total FROM orders WHERE id = $1", [id]);
    if (orderResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
    }

    const order = orderResult.rows[0];
    if (order.status !== "served" && order.status !== "preparing") {
      await client.query("ROLLBACK");
      return res.status(400).json({
        error: { code: "validation_error", message: `order cannot be paid in status "${order.status}"` },
      });
    }

    // check idempotency key
    if (idempotency_key) {
      const existing = await client.query(
        "SELECT id FROM idempotency_keys WHERE scope = 'order_pay' AND key = $1 AND restaurant_id = (SELECT restaurant_id FROM orders WHERE id = $1)",
        [idempotency_key]
      );
      if (existing.rows.length > 0) {
        await client.query("ROLLBACK");
        return res.status(200).json({
          order: {
            id: order.id,
            status: order.status,
            payment_status: order.payment_status,
            grand_total: order.grand_total,
          },
          message: "payment already recorded (idempotent)",
        });
      }
      // insert idempotency key
      await client.query(
        `INSERT INTO idempotency_keys (restaurant_id, scope, key, response)
         VALUES ((SELECT restaurant_id FROM orders WHERE id = $1), 'order_pay', $2, $3)`,
        [id, idempotency_key, JSON.stringify({ status: "pending" })]
      );
    }

    // add payment record
    const paymentResult = await client.query(
      `INSERT INTO payments (restaurant_id, order_id, amount, payment_method, status)
       VALUES ((SELECT restaurant_id FROM orders WHERE id = $1), $1, $2, $3, 'partial')
       RETURNING id, amount, payment_method, status`,
      [id, Number(amount), payment_method]
    );

    const payment = paymentResult.rows[0];

    // recalculate order payment status
    const paymentsResult = await client.query(
      `SELECT sum(amount) as total_amount, count(*) as paid_count, array_agg(status) as statuses
         FROM payments WHERE order_id = $1`,
      [id]
    );
    const payments = paymentsResult.rows[0];
    const totalPaid = Number(payments.total_amount || 0);
    const grandTotal = Number(order.grand_total || 0);

    let newPaymentStatus = "partial";
    if (totalPaid >= grandTotal) newPaymentStatus = "paid";
    else if (totalPaid > 0) newPaymentStatus = "partial";

    // update order payment_status
    await client.query(
      "UPDATE orders SET payment_status = $1, updated_at = now() WHERE id = $2",
      [newPaymentStatus, id]
    );

    await client.query("COMMIT");

    // broadcast status change if needed
    try {
      const ws = require("../ws/server");
      const room = `kitchen:${id}`;
      const payload = {
        type: "order:payment",
        orderId: id,
        paymentStatus: newPaymentStatus,
        amount: totalPaid,
        grandTotal,
      };
      ws.broadcastToRoom(room, payload);
    } catch (e) {
      console.warn("WS payment broadcast failed:", e.message);
    }

    res.json({
      order: {
        id: order.id,
        status: order.status,
        payment_status: newPaymentStatus,
        grand_total: order.grand_total,
        total_paid: totalPaid,
      },
      payment,
      message: `order paid: ${newPaymentStatus}`,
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

// GET /api/orders/:id/status-history - Get order status history
async function getOrderStatusHistory(req, res) {
  const { id } = req.params;

  const result = await pool.query(
    `SELECT id, status, changed_at, changed_by
       FROM order_status_log
      WHERE order_id = $1
      ORDER BY changed_at DESC`,
    [id]
  );

  res.json({
    order_id: id,
    history: result.rows.map((r) => ({
      id: r.id,
      status: r.status,
      changed_at: r.changed_at,
      changed_by: r.changed_by,
    })),
  });
}

module.exports = { createOrder, changeOrderStatus, payOrder, getOrderStatusHistory };
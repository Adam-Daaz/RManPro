"use strict";

const crypto = require("node:crypto");
const { pool } = require("../db/pool");
const { computeLineTax, roundMoney, taxSettings } = require("../services/tax");

// Helper: recalculate order totals via the DB-side recalc_order_total() function,
// which is the single source of truth for subtotal/tax_amount/grand_total.
async function recalculateOrderTotals(orderId, client = pool) {
  await client.query("SELECT recalc_order_total($1)", [orderId]);
}

// A typed failure the caller can turn into its own response: the HTTP route
// answers 400, the sync route reports it as a per-order conflict.
function orderError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

/**
 * Find or create the customer for an order. Kept outside the transaction: a
 * customer that ends up unused is harmless, a rolled-back order is not.
 */
async function resolveCustomer(restaurantId, { customer_id, customer_phone }) {
  if (customer_id) {
    const c = await pool.query(
      "SELECT id, phone FROM customers WHERE id = $1 AND restaurant_id = $2",
      [customer_id, restaurantId]
    );
    if (c.rows.length > 0) return c.rows[0];
  }
  if (customer_phone) {
    const c = await pool.query(
      "SELECT id, phone FROM customers WHERE phone = $1 AND restaurant_id = $2",
      [customer_phone, restaurantId]
    );
    if (c.rows.length > 0) return c.rows[0];
    const created = await pool.query(
      `INSERT INTO customers (restaurant_id, phone, loyalty_points)
       VALUES ($2, $1, 0)
       RETURNING id, phone`,
      [customer_phone, restaurantId]
    );
    return created.rows[0];
  }
  return null;
}

/**
 * Insert one order and its lines inside an open transaction.
 *
 * Shared by the single-order route and the offline batch, so a replayed queue
 * writes the same rows, totals and table state as a live till.
 *
 * When a line carries `expected_unit_price` (the price the till showed), it is
 * compared with the live menu price: the line is billed at the live price and
 * the difference comes back as a `price_mismatch` warning instead of failing
 * the sale after the food has been served.
 */
async function insertOrderWithItems(
  client,
  {
    restaurantId,
    userId,
    table_id,
    orderType,
    customer_id,
    customerRow,
    delivery_address,
    delivery_fee,
    notes,
    items,
    client_uuid,
    branch_id,
    // A queued offline sale has already been paid for: refusing it because the
    // kitchen flagged the item meanwhile would lose money the guest handed over.
    allowUnavailable = false,
  }
) {
  if (table_id) {
    const tableCheck = await client.query(
      "SELECT 1 FROM tables WHERE id = $1 AND restaurant_id = $2",
      [table_id, restaurantId]
    );
    if (tableCheck.rows.length === 0) {
      throw orderError(400, "validation_error", "invalid table for this restaurant");
    }
  }

  // Branch must belong to this restaurant, even on the offline replay path.
  if (branch_id) {
    const branchCheck = await client.query(
      "SELECT 1 FROM branches WHERE id = $1 AND restaurant_id = $2",
      [branch_id, restaurantId]
    );
    if (branchCheck.rows.length === 0) {
      throw orderError(400, "validation_error", "invalid branch for this restaurant");
    }
  }

  // The restaurant's VAT settings are snapshotted onto every line below, so a
  // later rate change cannot rewrite an already-issued order.
  const vat = await taxSettings(client, restaurantId);

  const orderResult = await client.query(
    `INSERT INTO orders (restaurant_id, table_id, customer_id, order_type, delivery_address, delivery_fee, status, notes, shift_id, created_by, client_uuid, branch_id, tax_mode, tax_rate)
     VALUES ($4, $1, $2, $6, $7, $8, 'pending', $3,
             (SELECT id FROM shifts WHERE status = 'open' AND restaurant_id = $4
               ORDER BY CASE WHEN staff_id = $5 THEN 0 ELSE 1 END, opened_at DESC LIMIT 1),
             $5, $9, $10, $11, $12)
     RETURNING id, status, subtotal, discount_total, tax_amount, grand_total, restaurant_id`,
    [
      table_id || null,
      customerRow ? customerRow.id : (customer_id || null),
      notes || null,
      restaurantId,
      userId,
      orderType,
      delivery_address || null,
      delivery_fee || 0,
      client_uuid || null,
      branch_id || null,
      vat.taxMode,
      vat.taxRate,
    ]
  );
  const order = orderResult.rows[0];
  const orderId = order.id;
  const warnings = [];

  for (const it of items) {
    const { menu_item_id, quantity, unit_price, split_id } = it;
    let chargedPrice = Number(unit_price || 0);

    // A menu item from another restaurant must never leak its name or be sold here.
    if (menu_item_id) {
      const menuCheck = await client.query(
        "SELECT name, price, is_available FROM menu_items WHERE id = $1 AND restaurant_id = $2",
        [menu_item_id, restaurantId]
      );
      if (menuCheck.rows.length === 0) {
        throw orderError(400, "validation_error", "invalid menu item for this restaurant");
      }
      if (menuCheck.rows[0].is_available === false && !allowUnavailable) {
        throw orderError(409, "item_unavailable", `${menuCheck.rows[0].name} is out of stock`);
      }
      if (it.expected_unit_price !== undefined && it.expected_unit_price !== null) {
        const livePrice = Number(menuCheck.rows[0].price);
        if (Number(it.expected_unit_price) !== livePrice) {
          warnings.push({
            code: "price_mismatch",
            menu_item_id,
            client_price: Number(it.expected_unit_price),
            server_price: livePrice,
          });
        }
        chargedPrice = livePrice;
      }
    }

    // Menu prices are what the guest was told; for an inclusive restaurant VAT
    // is backed out of that price, otherwise it is added on top. Either way the
    // line stores net + tax + rate, and grand_total comes from their sum.
    const lineGross = roundMoney(Number(quantity) * chargedPrice);
    const lineTax = computeLineTax({
      gross: lineGross,
      taxRate: vat.taxRate,
      taxMode: vat.taxMode,
    });

    await client.query(
      `INSERT INTO order_items (restaurant_id, order_id, menu_item_id, name_snapshot, unit_price, qty, line_total, line_discount, line_tax_rate, line_tax_amount, modifier_delta, split_id)
       VALUES ($7, $1, $2, COALESCE((SELECT name FROM menu_items WHERE id = $2 AND restaurant_id = $7), 'Item'), $4, $3, $5, 0, $6, $8, 0, $9)`,
      [
        orderId,
        menu_item_id,
        quantity,
        chargedPrice,
        lineTax.net,
        lineTax.rate,
        restaurantId,
        lineTax.tax,
        split_id || null,
      ]
    );
  }

  // Service charge is a percentage of the line net, fixed at creation like the
  // tax snapshot. recalc_order_total adds the VAT on it (and on the delivery
  // fee) according to the restaurant's tax mode.
  if (vat.serviceChargeRate > 0) {
    await client.query(
      "UPDATE orders SET service_charge = ROUND(subtotal * $2, 2) WHERE id = $1",
      [orderId, vat.serviceChargeRate]
    );
  }

  await recalculateOrderTotals(orderId, client);

  const totalsResult = await client.query(
    "SELECT subtotal, discount_total, tax_amount, grand_total FROM orders WHERE id = $1 AND restaurant_id = $2",
    [orderId, restaurantId]
  );
  const totals = totalsResult.rows[0] || {};
  order.subtotal = totals.subtotal;
  order.discount_total = totals.discount_total;
  order.tax_amount = totals.tax_amount;
  order.grand_total = totals.grand_total;

  // mark table as occupied (first order on this table)
  if (table_id) {
    await client.query(
      `UPDATE tables SET status = 'occupied' WHERE id = $1 AND status = 'free' AND restaurant_id = $2`,
      [table_id, restaurantId]
    );
  }

  return { order, orderId, warnings };
}

// POST /api/orders - Create new order
async function createOrder(req, res) {
  const {
    table_id,
    order_type,
    delivery_address,
    delivery_fee,
    customer_phone,
    customer_id,
    items,
    notes,
    idempotency_key,
    branch_id,
  } = req.body;

  const orderType = order_type || (table_id ? "dine_in" : "takeaway");

  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({
      error: { code: "validation_error", message: "items (non-empty array) are required" },
    });
  }
  if (orderType === "dine_in" && !table_id) {
    return res.status(400).json({
      error: { code: "validation_error", message: "table_id is required for dine_in orders" },
    });
  }
  if (orderType === "delivery" && !delivery_address) {
    return res.status(400).json({
      error: { code: "validation_error", message: "delivery_address is required for delivery orders" },
    });
  }

  const customerRow = await resolveCustomer(req.restaurant_id, { customer_id, customer_phone });

  if (branch_id) {
    const branchCheck = await pool.query(
      "SELECT 1 FROM branches WHERE id = $1 AND restaurant_id = $2",
      [branch_id, req.restaurant_id]
    );
    if (branchCheck.rows.length === 0) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
    }
  }

  // Idempotency: if a key is supplied and already recorded, return the existing order.
  if (idempotency_key) {
    const existing = await pool.query(
      `SELECT resource_id FROM idempotency_keys
        WHERE restaurant_id = $1 AND scope = 'orders.create' AND key = $2
          AND expires_at > now()`,
      [req.restaurant_id, idempotency_key]
    );
    if (existing.rows.length > 0 && existing.rows[0].resource_id) {
      const ord = await pool.query(
        `SELECT id, status, subtotal, discount_total, tax_amount, grand_total
           FROM orders WHERE id = $1 AND restaurant_id = $2`,
        [existing.rows[0].resource_id, req.restaurant_id]
      );
      if (ord.rows.length > 0) {
        const o = ord.rows[0];
        return res.status(200).json({
          order: {
            id: o.id,
            status: o.status,
            table_id,
            subtotal: o.subtotal,
            discount_total: o.discount_total,
            tax_amount: o.tax_amount,
            grand_total: o.grand_total,
          },
          message: "order already created (idempotent)",
        });
      }
    }
  }

  // start transaction: create order + order_items + update table status
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    let created;
    try {
      created = await insertOrderWithItems(client, {
        restaurantId: req.restaurant_id,
        userId: req.user.sub,
        table_id,
        orderType,
        customer_id,
        customerRow,
        delivery_address,
        delivery_fee,
        notes,
        items,
        branch_id,
      });
    } catch (err) {
      await client.query("ROLLBACK");
      if (err.status) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      }
      throw err;
    }

    const { order, orderId } = created;

    await client.query("COMMIT");

    // broadcast to kitchen WebSocket room (after commit so clients never see a
    // phantom order that failed to persist)
    try {
      const ws = require("../ws/server");
      const room = `restaurant:${order.restaurant_id}`;
      const payload = {
        type: "order:new",
        orderId,
        status: "pending",
        restaurant_id: order.restaurant_id,
      };
      ws.broadcastToRoom(room, payload);
    } catch (e) {
      // WebSocket broadcast is optional (not available in tests); ignore.
    }

    // Record idempotency key (if supplied) so replays return the same order.
    if (idempotency_key) {
      try {
        await pool.query(
          `INSERT INTO idempotency_keys
             (restaurant_id, scope, key, request_hash, response_status, response_body, resource_id, expires_at)
           VALUES ($1, 'orders.create', $2, $3, 201, $4, $5, now() + interval '24 hours')
           ON CONFLICT (restaurant_id, scope, key) DO NOTHING`,
          [
            req.restaurant_id,
            idempotency_key,
            crypto.createHash("sha256").update(JSON.stringify(req.body)).digest("hex"),
            JSON.stringify({
              order: {
                id: order.id,
                status: order.status,
                table_id,
                subtotal: order.subtotal,
                discount_total: order.discount_total,
                tax_amount: order.tax_amount,
                grand_total: order.grand_total,
              },
            }),
            orderId,
          ]
        );
      } catch (e) {
        // Idempotency recording is best-effort; do not fail the request.
      }
    }

    res.status(201).json({
      order: {
        id: order.id,
        status: order.status,
        order_type: orderType,
        table_id: table_id || null,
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
  const { status, source } = req.body || {};

  if (!status) {
    return res.status(400).json({
      error: { code: "validation_error", message: "status is required" },
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // fetch current status for transition check + log
    const beforeResult = await client.query(
      "SELECT status, restaurant_id FROM orders WHERE id = $1 AND restaurant_id = $2",
      [id, req.restaurant_id]
    );
    if (beforeResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        error: { code: "not_found", message: "order not found" },
      });
    }
    const fromStatus = beforeResult.rows[0].status;
    const restaurantId = beforeResult.rows[0].restaurant_id;

    const transitions = {
      pending: ["confirmed", "cancelled"],
      confirmed: ["preparing", "cancelled"],
      preparing: ["ready", "cancelled"],
      ready: ["served", "out_for_delivery", "cancelled", "preparing"],
      served: ["paid", "cancelled", "preparing"],
      out_for_delivery: ["delivered", "cancelled"],
      delivered: ["paid", "cancelled"],
      paid: [],
      cancelled: [],
    };
    if (!(transitions[fromStatus] || []).includes(status)) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        error: { code: "validation_error", message: `cannot transition from "${fromStatus}" to "${status}"` },
      });
    }

    // update order status
    const orderResult = await client.query(
      "UPDATE orders SET status = $1, updated_at = now() WHERE id = $2 AND restaurant_id = $3 RETURNING *",
      [status, id, req.restaurant_id]
    );

    if (orderResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        error: { code: "not_found", message: "order not found" },
      });
    }

    const order = orderResult.rows[0];

    // write to order_status_log (append-only)
    if (fromStatus !== status) {
      await client.query(
        `INSERT INTO order_status_log (restaurant_id, order_id, from_status, to_status, changed_by, role_at_time, source)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [restaurantId, id, fromStatus, status, req.user ? req.user.sub : null, req.user ? req.user.role : null, source ? String(source).trim() : "pos"]
      );
    }

    // if status -> confirmed, recalc totals and broadcast
    if (status === "confirmed") {
      await recalculateOrderTotals(id, client);

      // broadcast to kitchen
      try {
        const ws = require("../ws/server");
        const room = `restaurant:${order.restaurant_id}`;
        const payload = {
          type: "order:confirmed",
          orderId: id,
          status,
          restaurant_id: order.restaurant_id,
        };
        ws.broadcastToRoom(room, payload);
      } catch (e) {
        // WebSocket broadcast is optional; ignore.
      }
    }

    // if status -> paid, mark table as free
    if (status === "paid") {
      // table will be freed when shift closes; we just note it
    }

    await client.query("COMMIT");

    // Broadcast status changes (including KDS recall) so kitchen screens refresh.
    try {
      const ws = require("../ws/server");
      const room = `restaurant:${order.restaurant_id}`;
      ws.broadcastToRoom(room, {
        type: "order:status",
        orderId: id,
        status,
        restaurant_id: order.restaurant_id,
      });
    } catch (e) {
      // WebSocket broadcast is optional; ignore.
    }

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
    const orderResult = await client.query(
      "SELECT id, status, grand_total, restaurant_id, payment_status FROM orders WHERE id = $1 AND restaurant_id = $2",
      [id, req.restaurant_id]
    );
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

    // idempotency: if a payment with this key already exists, return it
    const paymentKey = idempotency_key || crypto.randomUUID();
    if (idempotency_key) {
      const existing = await client.query(
        `SELECT id, amount, method, status
           FROM payments
          WHERE idempotency_key = $1 AND restaurant_id = $2`,
        [idempotency_key, req.restaurant_id]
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
          payment: existing.rows[0],
          message: "payment already recorded (idempotent)",
        });
      }
    }

    // add payment record
    const paymentResult = await client.query(
      `INSERT INTO payments (restaurant_id, order_id, amount, method, status, idempotency_key, received_by)
       VALUES ($1, $2, $3, $4, 'captured', $5, $6)
       RETURNING id, amount, method, status`,
      [order.restaurant_id, id, Number(amount), payment_method, paymentKey, req.user ? req.user.sub : null]
    );

    const payment = paymentResult.rows[0];

    // recalculate order payment status
    const paymentsResult = await client.query(
      `SELECT COALESCE(SUM(amount), 0) AS total_amount
         FROM payments WHERE order_id = $1 AND restaurant_id = $2`,
      [id, req.restaurant_id]
    );
    const totalPaid = Number(paymentsResult.rows[0].total_amount || 0);
    const grandTotal = Number(order.grand_total || 0);

    let newPaymentStatus = "partial";
    if (totalPaid >= grandTotal) newPaymentStatus = "paid";
    else if (totalPaid > 0) newPaymentStatus = "partial";

    // update order payment_status
    await client.query(
      "UPDATE orders SET payment_status = $1, updated_at = now() WHERE id = $2 AND restaurant_id = $3",
      [newPaymentStatus, id, req.restaurant_id]
    );

    // Loyalty accrual: points for the captured amount.
    try {
      const custRes = await client.query(
        "SELECT customer_id FROM orders WHERE id = $1 AND restaurant_id = $2",
        [id, req.restaurant_id]
      );
      const custId = custRes.rows[0]?.customer_id;
      if (custId) {
        await client.query(
          `UPDATE customers
              SET loyalty_points = loyalty_points + $1,
                  total_spent = COALESCE(total_spent,0) + $2
            WHERE id = $3 AND restaurant_id = $4`,
          [Math.floor(Number(amount)), Number(amount), custId, req.restaurant_id]
        );
      }
    } catch (e) {
      // best-effort
    }

    await client.query("COMMIT");

    // broadcast status change if needed
    try {
      const ws = require("../ws/server");
      const room = `restaurant:${order.restaurant_id}`;
      const payload = {
        type: "order:payment",
        orderId: id,
        paymentStatus: newPaymentStatus,
        amount: totalPaid,
        grandTotal,
        restaurant_id: order.restaurant_id,
      };
      ws.broadcastToRoom(room, payload);
    } catch (e) {
      // WebSocket broadcast is optional; ignore.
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
    `SELECT l.id, l.from_status, l.to_status, l.changed_by, l.created_at
       FROM order_status_log l
       JOIN orders o ON o.id = l.order_id
      WHERE l.order_id = $1 AND o.restaurant_id = $2
      ORDER BY l.created_at DESC`,
    [id, req.restaurant_id]
  );

  res.json({
    order_id: id,
    history: result.rows.map((r) => ({
      id: r.id,
      from_status: r.from_status,
      to_status: r.to_status,
      changed_by: r.changed_by,
      changed_at: r.created_at,
    })),
  });
}

// GET /api/orders - List recent orders (with items) for the restaurant
async function listOrders(req, res) {
  const restaurantId = req.restaurant_id;
  try {
    const ordersResult = await pool.query(
      `SELECT id, status, payment_status, table_id, grand_total, created_at
         FROM orders
        WHERE restaurant_id = $1
        ORDER BY created_at DESC
        LIMIT 50`,
      [restaurantId]
    );
    const orders = ordersResult.rows;
    if (orders.length === 0) {
      return res.json({ orders: [] });
    }

    const ids = orders.map((o) => o.id);
    const itemsResult = await pool.query(
      `SELECT oi.id, oi.order_id, oi.name_snapshot, oi.qty, oi.unit_price, oi.line_total, oi.status,
              c.station
         FROM order_items oi
         LEFT JOIN menu_items mi ON mi.id = oi.menu_item_id
         LEFT JOIN categories c ON c.id = mi.category_id
        WHERE oi.order_id = ANY($1::uuid[]) AND oi.restaurant_id = $2
        ORDER BY oi.created_at`,
      [ids, restaurantId]
    );
    const itemsByOrder = new Map();
    for (const it of itemsResult.rows) {
      if (!itemsByOrder.has(it.order_id)) itemsByOrder.set(it.order_id, []);
      itemsByOrder.get(it.order_id).push({
        id: it.id,
        name: it.name_snapshot,
        quantity: Number(it.qty),
        unit_price: Number(it.unit_price),
        line_total: Number(it.line_total),
        status: it.status,
        station: it.station || "kitchen",
      });
    }

    res.json({
      orders: orders.map((o) => ({
        id: o.id,
        status: o.status,
        payment_status: o.payment_status,
        table_id: o.table_id,
        grand_total: Number(o.grand_total),
        created_at: o.created_at,
        items: itemsByOrder.get(o.id) || [],
      })),
    });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u;

/**
 * POST /api/orders/public - customer-facing order creation (no auth),
 * used by QR self-ordering. Resolves the restaurant from the table or body.
 */
async function createPublicOrder(req, res) {
  const z = require("zod");
  const orderItemSchema = z.object({
    menu_item_id: z.string().trim().regex(UUID_RE, "invalid menu_item_id"),
    quantity: z.number().int().positive(),
    unit_price: z.number().nonnegative().optional(),
  });
  const schema = z
    .object({
      restaurant_id: z.string().trim().regex(UUID_RE).optional(),
      table_id: z.string().trim().regex(UUID_RE).optional(),
      order_type: z.enum(["dine_in", "takeaway"]).optional(),
      items: z.array(orderItemSchema).min(1, "at least one item is required"),
      customer_name: z.string().trim().optional(),
      customer_phone: z.string().trim().optional(),
      idempotency_key: z.string().trim().optional(),
    })
    .superRefine((data, ctx) => {
      const type = data.order_type || (data.table_id ? "dine_in" : "takeaway");
      if (type === "dine_in" && !data.table_id) {
        ctx.addIssue({ code: "custom", path: ["table_id"], message: "table_id is required for dine_in orders" });
      }
    });

  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid input", details: parsed.error.format() } });
  }
  const data = parsed.data;

  let restaurantId = data.restaurant_id;
  if (data.table_id) {
    const t = await pool.query("SELECT restaurant_id FROM tables WHERE id = $1", [data.table_id]);
    if (t.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "table not found" } });
    }
    restaurantId = t.rows[0].restaurant_id;
  }
  if (!restaurantId) {
    return res.status(400).json({ error: { code: "validation_error", message: "restaurant_id or table_id is required" } });
  }

  const orderType = data.order_type || (data.table_id ? "dine_in" : "takeaway");
  const table_id = data.table_id || null;

  // Resolve customer (best-effort) by phone.
  const customerRow = await resolveCustomer(restaurantId, {
    customer_id: null,
    customer_phone: data.customer_phone,
  });

  // Validate menu items belong to restaurant and are available; charge the
  // live menu price so a client cannot tamper with the total.
  const livePrice = new Map();
  for (const it of data.items) {
    const m = await pool.query(
      "SELECT id, price, is_available, is_active FROM menu_items WHERE id = $1 AND restaurant_id = $2",
      [it.menu_item_id, restaurantId]
    );
    if (m.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "menu item not found" } });
    }
    if (!m.rows[0].is_active || m.rows[0].is_available === false) {
      return res.status(409).json({ error: { code: "item_unavailable", message: "menu item is not available" } });
    }
    livePrice.set(it.menu_item_id, Number(m.rows[0].price));
  }
  const pricedItems = data.items.map((it) => ({
    menu_item_id: it.menu_item_id,
    quantity: it.quantity,
    unit_price: livePrice.get(it.menu_item_id),
  }));

  // Idempotency replay.
  if (data.idempotency_key) {
    const existing = await pool.query(
      `SELECT resource_id FROM idempotency_keys
        WHERE restaurant_id = $1 AND scope = 'orders.create' AND key = $2
          AND expires_at > now()`,
      [restaurantId, data.idempotency_key]
    );
    if (existing.rows.length > 0 && existing.rows[0].resource_id) {
      const ord = await pool.query(
        `SELECT id, status, subtotal, discount_total, tax_amount, grand_total
           FROM orders WHERE id = $1 AND restaurant_id = $2`,
        [existing.rows[0].resource_id, restaurantId]
      );
      if (ord.rows.length > 0) {
        const o = ord.rows[0];
        return res.status(200).json({
          order: {
            id: o.id,
            status: o.status,
            table_id,
            subtotal: o.subtotal,
            discount_total: o.discount_total,
            tax_amount: o.tax_amount,
            grand_total: o.grand_total,
          },
          message: "order already created (idempotent)",
        });
      }
    }
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let created;
    try {
      created = await insertOrderWithItems(client, {
        restaurantId,
        userId: null,
        table_id,
        orderType,
        customer_id: null,
        customerRow,
        delivery_address: null,
        delivery_fee: 0,
        notes: data.customer_name ? `self-order: ${data.customer_name}` : null,
        items: pricedItems,
        branch_id: null,
        allowUnavailable: false,
      });
    } catch (err) {
      await client.query("ROLLBACK");
      if (err.status) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      }
      throw err;
    }
    const { order, orderId } = created;
    await client.query("COMMIT");

    if (data.idempotency_key) {
      try {
        await pool.query(
          `INSERT INTO idempotency_keys
             (restaurant_id, scope, key, request_hash, response_status, response_body, resource_id, expires_at)
           VALUES ($1, 'orders.create', $2, $3, 201, $4, $5, now() + interval '24 hours')
           ON CONFLICT (restaurant_id, scope, key) DO NOTHING`,
          [
            restaurantId,
            data.idempotency_key,
            crypto.createHash("sha256").update(JSON.stringify(req.body)).digest("hex"),
            JSON.stringify({ order: { id: order.id, status: order.status, grand_total: order.grand_total } }),
            orderId,
          ]
        );
      } catch (e) {
        // best-effort
      }
    }

    res.status(201).json({
      order: {
        id: order.id,
        status: order.status,
        order_type: orderType,
        table_id,
        subtotal: order.subtotal,
        discount_total: order.discount_total,
        tax_amount: order.tax_amount,
        grand_total: order.grand_total,
      },
      message: "order created",
    });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  } finally {
    client.release();
  }
}

module.exports = {
  createOrder,
  createPublicOrder,
  changeOrderStatus,
  payOrder,
  getOrderStatusHistory,
  listOrders,
  // Shared with the offline batch so a replayed queue writes the same rows.
  insertOrderWithItems,
  resolveCustomer,
  orderError,
};
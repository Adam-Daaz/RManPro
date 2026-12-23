"use strict";

const { handleError } = require("../lib/http-error");

const { pool } = require("../db/pool");
const { applyDiscountToLines } = require("../services/tax");
const z = require("zod");

const createSchema = z.object({
  name: z.string().trim().optional(),
  phone: z.string().trim().min(1, "phone is required"),
  email: z.string().trim().email().optional().or(z.literal("")),
  address: z.string().trim().optional(),
  notes: z.string().trim().optional(),
});

const updateSchema = z.object({
  name: z.string().trim().optional(),
  phone: z.string().trim().min(1).optional(),
  email: z.string().trim().email().optional().or(z.literal("")),
  address: z.string().trim().optional(),
  notes: z.string().trim().optional(),
});

const loyaltySchema = z.object({
  points: z.number().int(),
  reason: z.string().trim().min(1, "reason is required"),
  order_id: z
    .string()
    .trim()
    .regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u)
    .optional(),
  replace: z.boolean().optional(),
});

async function listCustomers(req, res) {
  const restaurantId = req.restaurant_id;
  const { search, page = "1", limit = "20" } = req.query;
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const offset = (pageNum - 1) * limitNum;

  const params = [restaurantId];
  let searchSql = "";
  if (search && search.trim()) {
    params.push(`%${search.trim()}%`);
    searchSql = ` AND (name ILIKE $${params.length} OR phone ILIKE $${params.length})`;
  }

  try {
    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS total FROM customers WHERE restaurant_id = $1${searchSql}`,
      params
    );
    const total = countResult.rows[0].total;

    params.push(limitNum, offset);
    const result = await pool.query(
      `SELECT id, name, phone, email, address, loyalty_points, total_spent, orders_count, notes, created_at, updated_at
         FROM customers WHERE restaurant_id = $1${searchSql}
         ORDER BY created_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    const segmentOf = (c) => {
      const visits = Number(c.orders_count || 0);
      const spent = Number(c.total_spent || 0);
      if (visits >= 10 || spent >= 1000) return "vip";
      if (visits >= 3) return "regular";
      return "new";
    };
    const customers = result.rows.map((c) => ({
      ...c,
      visits: Number(c.orders_count || 0),
      segment: segmentOf(c),
    }));
    res.json({
      customers,
      pagination: { page: pageNum, limit: limitNum, total, pages: Math.ceil(total / limitNum) },
    });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function getCustomer(req, res) {
  const { id } = req.params;
  try {
    const result = await pool.query(
      `SELECT id, name, phone, email, address, loyalty_points, total_spent, orders_count, notes, created_at, updated_at
         FROM customers WHERE id = $1 AND restaurant_id = $2`,
      [id, req.restaurant_id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "customer not found" } });
    }
    const c = result.rows[0];
    const visits = Number(c.orders_count || 0);
    const spent = Number(c.total_spent || 0);
    const segment = (visits >= 10 || spent >= 1000) ? "vip" : (visits >= 3 ? "regular" : "new");
    res.json({ customer: { ...c, visits, segment } });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function getCustomerOrders(req, res) {
  const { id } = req.params;
  try {
    const cust = await pool.query(
      "SELECT id FROM customers WHERE id = $1 AND restaurant_id = $2",
      [id, req.restaurant_id]
    );
    if (cust.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "customer not found" } });
    }

    const result = await pool.query(
      `SELECT id, order_number, order_type, status, payment_status, subtotal, discount_total, tax_amount, grand_total, created_at
         FROM orders
        WHERE customer_id = $1 AND restaurant_id = $2
        ORDER BY created_at DESC
        LIMIT 100`,
      [id, req.restaurant_id]
    );
    res.json({ orders: result.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function createCustomer(req, res) {
  const result = createSchema.safeParse(req.body);
  if (!result.success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid input", details: result.error.format() } });
  }
  const data = result.data;
  try {
    const insert = await pool.query(
      `INSERT INTO customers (restaurant_id, name, phone, email, address, notes)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, name, phone, email, address, loyalty_points, total_spent, orders_count, notes, created_at, updated_at`,
      [req.restaurant_id, data.name || null, data.phone, data.email || null, data.address || null, data.notes || null]
    );
    res.status(201).json({ customer: insert.rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: { code: "conflict", message: "customer with this phone already exists" } });
    }
    handleError(res, err, req);
  }
}

async function updateCustomer(req, res) {
  const { id } = req.params;
  const result = updateSchema.safeParse(req.body);
  if (!result.success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid input", details: result.error.format() } });
  }
  const data = result.data;
  const fields = [];
  const values = [];
  let idx = 1;
  for (const key of ["name", "phone", "email", "address", "notes"]) {
    if (data[key] !== undefined) {
      fields.push(`${key} = $${idx}`);
      values.push(data[key] === "" ? null : data[key]);
      idx++;
    }
  }
  if (fields.length === 0) {
    return res.status(400).json({ error: { code: "validation_error", message: "no fields to update" } });
  }
  fields.push("updated_at = now()");
  values.push(id, req.restaurant_id);

  try {
    const update = await pool.query(
      `UPDATE customers SET ${fields.join(", ")}
        WHERE id = $${idx} AND restaurant_id = $${idx + 1}
        RETURNING id, name, phone, email, address, loyalty_points, total_spent, orders_count, notes, created_at, updated_at`,
      values
    );
    if (update.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "customer not found" } });
    }
    res.json({ customer: update.rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: { code: "conflict", message: "phone already in use" } });
    }
    handleError(res, err, req);
  }
}

async function adjustLoyalty(req, res) {
  const { id } = req.params;
  const result = loyaltySchema.safeParse(req.body);
  if (!result.success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid input", details: result.error.format() } });
  }
  const data = result.data;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const custResult = await client.query(
      "SELECT id, loyalty_points FROM customers WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
      [id, req.restaurant_id]
    );
    if (custResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "customer not found" } });
    }
    const current = custResult.rows[0].loyalty_points;
    let newPoints;
    if (data.replace) {
      newPoints = data.points;
    } else {
      newPoints = current + data.points;
    }
    if (newPoints < 0) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: { code: "validation_error", message: "loyalty points cannot be negative" } });
    }

    const upd = await client.query(
      `UPDATE customers SET loyalty_points = $1, updated_at = now()
        WHERE id = $2 AND restaurant_id = $3 RETURNING id, loyalty_points`,
      [newPoints, id, req.restaurant_id]
    );

    // record transaction in order? We don't have a loyalty_transactions table; store via notes? Keep minimal.
    await client.query("COMMIT");
    res.json({ customer: { id: upd.rows[0].id, loyalty_points: upd.rows[0].loyalty_points }, previous: current, reason: data.reason, order_id: data.order_id || null });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

const UUID_RE_C = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u;

/**
 * POST /api/customers/:id/loyalty/redeem - Redeem loyalty points against an order
 */
async function redeemLoyalty(req, res) {
  const { id } = req.params;
  if (!UUID_RE_C.test(id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid customer id" } });
  }
  const { order_id, points, amount } = req.body || {};
  if (!order_id || !UUID_RE_C.test(order_id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid order_id" } });
  }
  const pts = typeof points === "number" && points > 0 ? Math.floor(points) : 0;
  if (pts <= 0) {
    return res.status(400).json({ error: { code: "validation_error", message: "points must be a positive number" } });
  }
  const redeemAmount = typeof amount === "number" && amount > 0 ? amount : pts;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const cust = await client.query(
      "SELECT id, loyalty_points FROM customers WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
      [id, req.restaurant_id]
    );
    if (cust.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "customer not found" } });
    }
    if (cust.rows[0].loyalty_points < pts) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: { code: "insufficient_points", message: "not enough loyalty points" } });
    }

    const order = await client.query(
      "SELECT id, restaurant_id, grand_total, discount_total FROM orders WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
      [order_id, req.restaurant_id]
    );
    if (order.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
    }

    // deduct points
    await client.query(
      "UPDATE customers SET loyalty_points = loyalty_points - $1, updated_at = now() WHERE id = $2 AND restaurant_id = $3",
      [pts, id, req.restaurant_id]
    );

    const actorId = req.user ? req.user.sub : null;
    await client.query(
      `INSERT INTO order_discounts (restaurant_id, order_id, discount_id, type, value, amount, reason, applied_by, approved_by)
       VALUES ($1, $2, NULL, 'fixed', $3, $4, $5, $6, NULL)`,
      [req.restaurant_id, order_id, redeemAmount, redeemAmount, "loyalty redemption", actorId]
    );

    const discountsResult = await client.query(
      `SELECT COALESCE(SUM(amount), 0) AS total_discount FROM order_discounts WHERE order_id = $1 AND restaurant_id = $2`,
      [order_id, req.restaurant_id]
    );
    const totalDiscount = Number(discountsResult.rows[0].total_discount || 0);
    await client.query(
      "UPDATE orders SET discount_total = $1, updated_at = now() WHERE id = $2 AND restaurant_id = $3",
      [totalDiscount, order_id, req.restaurant_id]
    );
    await applyDiscountToLines(client, { orderId: order_id, restaurantId: req.restaurant_id, discountTotal: totalDiscount });
    await client.query("SELECT recalc_order_total($1)", [order_id]);
    await client.query("SELECT recalc_order_payment_status($1)", [order_id]);

    await client.query("COMMIT");
    res.json({ message: "loyalty redeemed", customer_id: id, order_id, points_redeemed: pts, amount: redeemAmount });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

/**
 * GET /api/customers/:id/insights - Customer insights
 */
async function customerInsights(req, res) {
  const { id } = req.params;
  if (!UUID_RE_C.test(id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  }
  const cust = await pool.query(
    `SELECT id, name, phone, loyalty_points, total_spent, orders_count, created_at FROM customers WHERE id = $1 AND restaurant_id = $2`,
    [id, req.restaurant_id]
  );
  if (cust.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "customer not found" } });
  }
  const orders = await pool.query(
    `SELECT COUNT(*)::int AS orders, COALESCE(SUM(grand_total),0) AS total_spent,
            COALESCE(AVG(grand_total),0) AS avg_order, COALESCE(MAX(grand_total),0) AS max_order,
            COALESCE(MIN(created_at), now()) AS first_order, COALESCE(MAX(created_at), now()) AS last_order
       FROM orders WHERE customer_id = $1 AND restaurant_id = $2`,
    [id, req.restaurant_id]
  );
  const recent = await pool.query(
    `SELECT id, grand_total, status, payment_status, created_at FROM orders WHERE customer_id = $1 AND restaurant_id = $2 ORDER BY created_at DESC LIMIT 5`,
    [id, req.restaurant_id]
  );
  res.json({ customer: cust.rows[0], insights: orders.rows[0], recent_orders: recent.rows });
}

/**
 * GET /api/customers/insights - Aggregate customer insights
 */
async function customerInsightsAggregate(req, res) {
  const result = await pool.query(
    `SELECT COUNT(*)::int AS total_customers,
            COALESCE(SUM(total_spent),0) AS total_revenue,
            COALESCE(SUM(loyalty_points),0)::int AS total_loyalty_points,
            COALESCE(AVG(total_spent),0) AS avg_customer_spend
       FROM customers WHERE restaurant_id = $1`,
    [req.restaurant_id]
  );
  const top = await pool.query(
    `SELECT id, name, phone, total_spent, orders_count, loyalty_points
       FROM customers WHERE restaurant_id = $1 ORDER BY total_spent DESC NULLS LAST LIMIT 10`,
    [req.restaurant_id]
  );
  res.json({ aggregate: result.rows[0], top_customers: top.rows });
}

module.exports = { listCustomers, getCustomer, getCustomerOrders, createCustomer, updateCustomer, adjustLoyalty, redeemLoyalty, customerInsights, customerInsightsAggregate };
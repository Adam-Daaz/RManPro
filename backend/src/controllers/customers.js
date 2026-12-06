"use strict";

const { pool } = require("../db/pool");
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
  let where = "WHERE restaurant_id = $1";
  if (search && search.trim()) {
    params.push(`%${search.trim()}%`);
    where += ` AND (name ILIKE $${params.length} OR phone ILIKE $${params.length})`;
  }

  try {
    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS total FROM customers ${where}`,
      params
    );
    const total = countResult.rows[0].total;

    params.push(limitNum, offset);
    const result = await pool.query(
      `SELECT id, name, phone, email, address, loyalty_points, total_spent, orders_count, notes, created_at, updated_at
         FROM customers ${where}
         ORDER BY created_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    res.json({
      customers: result.rows,
      pagination: { page: pageNum, limit: limitNum, total, pages: Math.ceil(total / limitNum) },
    });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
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
    res.json({ customer: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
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
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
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
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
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
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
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
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  } finally {
    client.release();
  }
}

module.exports = { listCustomers, getCustomer, getCustomerOrders, createCustomer, updateCustomer, adjustLoyalty };
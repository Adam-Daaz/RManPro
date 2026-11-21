"use strict";

const { pool } = require("../db/pool");
const z = require("zod");

/**
 * POST /api/discounts - Define promotion code or offer
 * Body: { code, name, type, value, scope, applies_to, min_order_total, max_discount, starts_at, ends_at, usage_limit, per_customer_limit, requires_approval_over }
 * Auth: required (admin)
 */
async function createDiscount(req, res) {
  const schema = z.object({
    code: z.string().trim().optional(),
    name: z.string().trim().min(1, "name is required"),
    type: z.enum(["percent", "fixed", "free_item"]),
    value: z.number().nonnegative("value must be non-negative").default(0),
    scope: z.enum(["order", "item", "category"]).default("order"),
    applies_to: z.string().trim().uuid().optional(),
    min_order_total: z.number().nonnegative().default(0),
    max_discount: z.number().optional(),
    starts_at: z.string().trim().optional(),
    ends_at: z.string().trim().optional(),
    usage_limit: z.number().int().positive().optional(),
    per_customer_limit: z.number().int().positive().optional(),
    requires_approval_over: z.number().nonnegative().optional(),
  });

  try {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      return res.status(400).json({
        error: { code: "validation_error", message: "invalid input", details: result.error.format() },
      });
    }

    const data = result.data;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const insertResult = await client.query(
        `INSERT INTO discounts (restaurant_id, code, name, type, value, scope, applies_to, min_order_total, max_discount, starts_at, ends_at, usage_limit, per_customer_limit, requires_approval_over, is_active)
         VALUES ((SELECT restaurant_id FROM orders ORDER BY created_at DESC LIMIT 1), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, TRUE)
         RETURNING id, code, name, type, value, scope, applies_to, min_order_total, max_discount, starts_at, ends_at, usage_limit, per_customer_limit, requires_approval_over, is_active, created_at`,
        [data.code, data.name, data.type, data.value, data.scope, data.applies_to, data.min_order_total, data.max_discount, data.starts_at, data.ends_at, data.usage_limit, data.per_customer_limit, data.requires_approval_over]
      );

      await client.query("COMMIT");

      res.status(201).json({ discount: insertResult.rows[0] });
    } catch (err) {
      await client.query("ROLLBACK");
      res.status(500).json({
        error: { code: "internal_error", message: err.message },
      });
    } finally {
      client.release();
    }
  } catch (err) {
    res.status(500).json({
      error: { code: "internal_error", message: err.message },
    });
  }
}

/**
 * GET /api/discounts - List discounts with optional filters
 */
async function listDiscounts(req, res) {
  const { active, from, to } = req.query;
  let query = `SELECT id, code, name, type, value, scope, applies_to, min_order_total, max_discount, used_count, is_active, created_at FROM discounts`;
  const params = [];
  let paramCount = 0;

  if (active !== undefined) {
    paramCount++;
    query += ` WHERE is_active = $${paramCount}`;
    params.push(active === 'true');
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
  res.json({ discounts: result.rows });
}

/**
 * GET /api/discounts/validate - Validate discount code for POS
 * Query: { code }
 */
async function validateDiscountCode(req, res) {
  const { code } = req.query;

  if (!code) {
    return res.status(400).json({
      error: { code: "validation_error", message: "code query parameter is required" },
    });
  }

  const result = await pool.query(
    `SELECT id, code, name, type, value, scope, applies_to, min_order_total, max_discount, is_active, starts_at, ends_at FROM discounts WHERE code = $1 AND is_active = TRUE`,
    [code]
  );

  if (result.rows.length === 0) {
    return res.json({ valid: false, message: "invalid or inactive code" });
  }

  const discount = result.rows[0];
  const now = new Date();

  // Check date range
  let valid = true;
  if (discount.starts_at && new Date(discount.starts_at) > now) valid = false;
  if (discount.ends_at && new Date(discount.ends_at) < now) valid = false;

  if (!valid) {
    return res.json({ valid: false, message: "discount not active at this time" });
  }

  // Check usage limits
  if (discount.usage_limit !== undefined && discount.used_count >= discount.usage_limit) {
    return res.json({ valid: false, message: "discount usage limit reached" });
  }

  res.json({ valid: true, discount: { id: discount.id, name: discount.name, type: discount.type, value: discount.value, scope: discount.scope } });
}

/**
 * POST /api/orders/:id/discounts - Apply discount to order
 * Body: { discount_id, type, amount, reason, applied_by }
 * Auth: required (cashier/manager)
 */
async function applyDiscount(req, res) {
  const { id: orderId } = req.params;
  const { discount_id, type, amount, reason, applied_by } = req.body;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Check order exists and can receive discounts
    const orderResult = await client.query(
      "SELECT id, status, payment_status, grand_total FROM orders WHERE id = $1",
      [orderId]
    );
    if (orderResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
    }

    const order = orderResult.rows[0];

    // Apply discount
    const dr = await client.query(
      `INSERT INTO order_discounts (restaurant_id, order_id, discount_id, type, value, amount, reason, applied_by, created_at)
       VALUES ((SELECT restaurant_id FROM orders WHERE id = $1), $1, $2, $3, $4, $5, $6, $7, now())
       RETURNING id, type, value, amount, reason, applied_by, created_at`,
      [orderId, discount_id, type, amount || 0, amount || 0, reason || 'promo code', applied_by]
    );

    // Update discount used_count
    if (discount_id) {
      await client.query(
        "UPDATE discounts SET used_count = used_count + 1 WHERE id = $1",
        [discount_id]
      );
    }

    // Recalculate order totals
    const discountsResult = await client.query(
      `SELECT sum(amount) as total_discount FROM order_discounts WHERE order_id = $1`,
      [orderId]
    );
    const totalDiscount = Number(discountsResult.rows[0].total_discount || 0);

    const newGrandTotal = Number(order.grand_total) - totalDiscount;
    const paymentStatus = newGrandTotal <= 0 ? 'paid' : 'partial';

    await client.query(
      "UPDATE orders SET grand_total = $1, payment_status = $2, updated_at = now() WHERE id = $3",
      [newGrandTotal, paymentStatus, orderId]
    );

    await client.query("COMMIT");

    res.json({
      discount: dr.rows[0],
      order: {
        id: order.id,
        grand_total: newGrandTotal,
        payment_status: paymentStatus,
        total_discount: totalDiscount,
      },
      message: `discount applied`,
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
 * DELETE /api/orders/:id/discounts/:rowId - Remove discount line
 */
async function removeDiscount(req, res) {
  const { id: orderId, rowId } = req.params;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Check discount exists and belongs to this order
    const dr = await client.query(
      "SELECT id, discount_id, type, amount FROM order_discounts WHERE id = $1 AND order_id = $2",
      [rowId, orderId]
    );
    if (dr.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "discount not found" } });
    }

    const order = dr.rows[0];

    // Remove discount
    await client.query(
      "DELETE FROM order_discounts WHERE id = $1",
      [rowId]
    );

    // Recalculate order totals
    const discountsResult = await client.query(
      `SELECT sum(amount) as total_discount FROM order_discounts WHERE order_id = $1`,
      [orderId]
    );
    const totalDiscount = Number(discountsResult.rows[0].total_discount || 0);

    const newGrandTotal = Number(order.grand_total) - totalDiscount;
    let paymentStatus = "partial";
    if (totalDiscount === 0) {
      paymentStatus = "partial";
    }

    await client.query(
      "UPDATE orders SET grand_total = $1, payment_status = $2, updated_at = now() WHERE id = $3",
      [newGrandTotal, paymentStatus, orderId]
    );

    await client.query("COMMIT");

    res.json({
      message: "discount removed",
      order: {
        id: orderId,
        grand_total: newGrandTotal,
        payment_status: paymentStatus,
      },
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

module.exports = { createDiscount, listDiscounts, validateDiscountCode, applyDiscount, removeDiscount };
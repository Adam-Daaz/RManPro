"use strict";

const { pool } = require("../db/pool");
const { applyDiscountToLines } = require("../services/tax");
const { recordAudit } = require("../lib/audit");
const z = require("zod");

/**
 * POST /api/discounts - Define promotion code or offer
 */
async function createDiscount(req, res) {
  const schema = z.object({
    code: z.string().trim().optional(),
    name: z.string().trim().min(1, "name is required"),
    type: z.enum(["percent", "fixed", "free_item"]),
    value: z.number().nonnegative("value must be non-negative").default(0),
    scope: z.enum(["order", "item", "category"]).default("order"),
    applies_to: z.string().trim().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u).optional(),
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
    const restaurantId = req.restaurant_id;

    const insertResult = await pool.query(
      `INSERT INTO discounts (restaurant_id, code, name, type, value, scope, applies_to, min_order_total, max_discount, starts_at, ends_at, usage_limit, per_customer_limit, requires_approval_over, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, TRUE)
       RETURNING id, code, name, type, value, scope, applies_to, min_order_total, max_discount, starts_at, ends_at, usage_limit, per_customer_limit, requires_approval_over, is_active, created_at`,
      [restaurantId, data.code || null, data.name, data.type, data.value, data.scope, data.applies_to || null, data.min_order_total, data.max_discount || null, data.starts_at || null, data.ends_at || null, data.usage_limit || null, data.per_customer_limit || null, data.requires_approval_over || null]
    );

    res.status(201).json({ discount: insertResult.rows[0] });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

/**
 * GET /api/discounts - List discounts with optional filters
 */
async function listDiscounts(req, res) {
  const { active, from, to } = req.query;
  const params = [req.restaurant_id];
  let query = `SELECT id, code, name, type, value, scope, applies_to, min_order_total, max_discount, used_count, is_active, created_at FROM discounts WHERE restaurant_id = $1`;

  if (active !== undefined) {
    params.push(active === "true");
    query += ` AND is_active = $${params.length}`;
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
  res.json({ discounts: result.rows });
}

/**
 * GET /api/discounts/validate - Validate discount code for POS
 */
async function validateDiscountCode(req, res) {
  const { code } = req.query;

  if (!code) {
    return res.status(400).json({
      error: { code: "validation_error", message: "code query parameter is required" },
    });
  }

  const result = await pool.query(
    `SELECT id, code, name, type, value, scope, applies_to, min_order_total, max_discount, is_active, starts_at, ends_at, used_count, usage_limit
       FROM discounts WHERE code = $1 AND restaurant_id = $2 AND is_active = TRUE`,
    [code, req.restaurant_id]
  );

  if (result.rows.length === 0) {
    return res.json({ valid: false, message: "invalid or inactive code" });
  }

  const discount = result.rows[0];
  const now = new Date();

  let valid = true;
  if (discount.starts_at && new Date(discount.starts_at) > now) valid = false;
  if (discount.ends_at && new Date(discount.ends_at) < now) valid = false;
  if (discount.usage_limit !== null && discount.used_count >= discount.usage_limit) valid = false;

  if (!valid) {
    return res.json({ valid: false, message: "discount not active at this time" });
  }

  res.json({ valid: true, discount: { id: discount.id, name: discount.name, type: discount.type, value: discount.value, scope: discount.scope } });
}

/**
 * POST /api/orders/:id/discounts - Apply discount to order
 */
async function applyDiscount(req, res) {
  const { id: orderId } = req.params;
  const { discount_id, type, amount, reason } = req.body;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // FOR UPDATE serialises two cashiers discounting the same bill at once.
    const orderResult = await client.query(
      `SELECT id, status, payment_status, grand_total, subtotal, tax_amount, discount_total, restaurant_id
         FROM orders WHERE id = $1 AND restaurant_id = $2 FOR UPDATE`,
      [orderId, req.restaurant_id]
    );
    if (orderResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
    }

    const order = orderResult.rows[0];
    // Discounts are quoted against the bill before any discount. The lines'
    // base prices give that number even after a previous discount re-priced
    // them: using subtotal + tax here would count the earlier discount twice,
    // so a second code would apply to a bill that no longer exists.
    const baseResult = await client.query(
      `SELECT COUNT(*)::int AS lines,
              COALESCE(SUM(ROUND(unit_price * qty
                + COALESCE(modifier_delta, 0)
                - COALESCE(line_discount, 0), 2)), 0) AS gross
         FROM order_items WHERE order_id = $1 AND restaurant_id = $2`,
      [orderId, req.restaurant_id]
    );
    const base = baseResult.rows[0];
    // An order written without line rows (a manual/imported bill) has no base
    // prices to sum; its own totals plus the discounts already booked are the
    // closest thing to the pre-discount bill.
    const grossTotal =
      base.lines > 0
        ? Number(base.gross)
        : Number(order.subtotal || 0) +
          Number(order.tax_amount || 0) +
          Number(order.discount_total || 0);
    // The actor always comes from the token: a client-supplied applied_by would
    // let a cashier write the write-off under somebody else's name.
    const actorId = req.user ? req.user.sub : null;
    const role = req.user ? req.user.role : null;
    if (!actorId) {
      await client.query("ROLLBACK");
      return res.status(401).json({ error: { code: "unauthenticated", message: "signed-in user required" } });
    }

    // Resolve a coded discount on the server: trusting the client's `amount`
    // for a 10% code would let the till invent any number.
    let definition = null;
    let appliedType = type || "fixed";
    let appliedValue = Number(amount || 0);
    let appliedAmount = Number(amount || 0);

    if (discount_id) {
      const found = await client.query(
        `SELECT id, name, type, value, min_order_total, max_discount, is_active,
                starts_at, ends_at, usage_limit, used_count, requires_approval_over
           FROM discounts
          WHERE id = $1 AND restaurant_id = $2`,
        [discount_id, req.restaurant_id]
      );
      if (found.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: { code: "validation_error", message: "invalid discount for this restaurant" },
        });
      }
      definition = found.rows[0];
      const now = new Date();
      const notLive =
        !definition.is_active ||
        (definition.starts_at && new Date(definition.starts_at) > now) ||
        (definition.ends_at && new Date(definition.ends_at) < now) ||
        (definition.usage_limit !== null && definition.used_count >= definition.usage_limit);
      if (notLive) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: { code: "discount_not_active", message: "discount is not active now" } });
      }
      if (grossTotal < Number(definition.min_order_total || 0)) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: {
            code: "discount_min_order",
            message: `order total is below the discount minimum (${Number(definition.min_order_total).toFixed(2)})`,
          },
        });
      }

      appliedType = definition.type;
      appliedValue = Number(definition.value);
      if (appliedType === "percent") {
        appliedAmount = Math.round(grossTotal * appliedValue) / 100;
        if (definition.max_discount !== null) {
          appliedAmount = Math.min(appliedAmount, Number(definition.max_discount));
        }
      } else if (appliedType === "fixed") {
        appliedAmount = appliedValue;
      }
      // free_item keeps the amount the caller sends; it is capped below.
    } else {
      // An unexplained manual write-off is the exact abuse the audit trail is
      // for, so the DB constraint becomes an API rule with a clear code.
      if (!reason || !String(reason).trim()) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: { code: "reason_required", message: "a manual discount needs a reason" } });
      }
    }

    if (!Number.isFinite(appliedAmount) || appliedAmount <= 0) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        error: { code: "validation_error", message: "discount amount must be a positive number" },
      });
    }

    const remaining = grossTotal - Number(order.discount_total || 0);
    if (appliedAmount > remaining) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        error: {
          code: "discount_exceeds_order",
          message: `discount exceeds the remaining order total (${remaining.toFixed(2)})`,
        },
      });
    }

    // Role ceiling: the cashier limit, tightened by the code's own threshold.
    const configured = Number(process.env.DISCOUNT_CASHIER_LIMIT);
    const cashierLimit = Number.isFinite(configured) && configured >= 0 ? configured : 100;
    const definitionThreshold =
      definition && definition.requires_approval_over !== null
        ? Number(definition.requires_approval_over)
        : cashierLimit;
    const approvalThreshold = Math.min(cashierLimit, definitionThreshold);
    const isCashier = role === "cashier";

    if (isCashier && appliedAmount > approvalThreshold) {
      await client.query("ROLLBACK");
      return res.status(403).json({
        error: {
          code: "discount_requires_approval",
          message: `discount above ${approvalThreshold.toFixed(2)} requires a manager`,
        },
      });
    }
    // A manager clearing their own over-threshold discount is the approver.
    const approvedBy = !isCashier && appliedAmount > approvalThreshold ? actorId : null;

    const dr = await client.query(
      `INSERT INTO order_discounts (restaurant_id, order_id, discount_id, type, value, amount, reason, applied_by, approved_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, type, value, amount, reason, applied_by, approved_by, created_at`,
      [
        order.restaurant_id,
        orderId,
        discount_id || null,
        appliedType,
        appliedValue,
        appliedAmount,
        reason || (definition ? definition.name : null),
        actorId,
        approvedBy,
      ]
    );

    if (discount_id) {
      await client.query(
        "UPDATE discounts SET used_count = used_count + 1 WHERE id = $1 AND restaurant_id = $2",
        [discount_id, req.restaurant_id]
      );
    }

    // recompute discount_total
    const discountsResult = await client.query(
      `SELECT COALESCE(SUM(amount), 0) AS total_discount FROM order_discounts WHERE order_id = $1 AND restaurant_id = $2`,
      [orderId, req.restaurant_id]
    );
    const totalDiscount = Number(discountsResult.rows[0].total_discount || 0);

    await client.query(
      "UPDATE orders SET discount_total = $1, updated_at = now() WHERE id = $2 AND restaurant_id = $3",
      [totalDiscount, orderId, req.restaurant_id]
    );
    // The VAT on a discounted invoice must be the VAT inside what is actually
    // charged, so the discount is spread over the lines before recalc. Running
    // it with the remaining total also restores lines when a discount is removed.
    await applyDiscountToLines(client, {
      orderId,
      restaurantId: req.restaurant_id,
      discountTotal: totalDiscount,
    });
    await client.query("SELECT recalc_order_total($1)", [orderId]);
    await client.query("SELECT recalc_order_payment_status($1)", [orderId]);

    // The write-off itself is the auditable event: who, how much, under which
    // code, with which reason, and whether a manager had to clear it.
    await recordAudit(client, {
      restaurant_id: req.restaurant_id,
      user: req.user,
      action: "discount.applied",
      entity_type: "order_discount",
      entity_id: dr.rows[0].id,
      details: {
        order_id: orderId,
        discount_id: discount_id || null,
        code: definition ? definition.name : null,
        type: appliedType,
        value: appliedValue,
        amount: appliedAmount,
        reason: reason || (definition ? definition.name : null),
        approved_by: approvedBy,
        order_total_before: Number(order.discount_total || 0),
      },
    });

    await client.query("COMMIT");

    const updatedOrder = await pool.query(
      "SELECT grand_total, payment_status, discount_total FROM orders WHERE id = $1 AND restaurant_id = $2",
      [orderId, req.restaurant_id]
    );

    res.json({
      discount: dr.rows[0],
      order: {
        id: order.id,
        grand_total: updatedOrder.rows[0].grand_total,
        payment_status: updatedOrder.rows[0].payment_status,
        total_discount: updatedOrder.rows[0].discount_total,
      },
      message: "discount applied",
    });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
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

    const dr = await client.query(
      "SELECT id, discount_id FROM order_discounts WHERE id = $1 AND order_id = $2 AND restaurant_id = $3",
      [rowId, orderId, req.restaurant_id]
    );
    if (dr.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "discount not found" } });
    }

    await client.query(
      "DELETE FROM order_discounts WHERE id = $1 AND restaurant_id = $2",
      [rowId, req.restaurant_id]
    );

    const discountsResult = await client.query(
      `SELECT COALESCE(SUM(amount), 0) AS total_discount FROM order_discounts WHERE order_id = $1 AND restaurant_id = $2`,
      [orderId, req.restaurant_id]
    );
    const totalDiscount = Number(discountsResult.rows[0].total_discount || 0);

    await client.query(
      "UPDATE orders SET discount_total = $1, updated_at = now() WHERE id = $2 AND restaurant_id = $3",
      [totalDiscount, orderId, req.restaurant_id]
    );
    // The VAT on a discounted invoice must be the VAT inside what is actually
    // charged, so the discount is spread over the lines before recalc. Running
    // it with the remaining total also restores lines when a discount is removed.
    await applyDiscountToLines(client, {
      orderId,
      restaurantId: req.restaurant_id,
      discountTotal: totalDiscount,
    });
    await client.query("SELECT recalc_order_total($1)", [orderId]);
    await client.query("SELECT recalc_order_payment_status($1)", [orderId]);

    // Removing a write-off is as sensitive as applying one.
    await recordAudit(client, {
      restaurant_id: req.restaurant_id,
      user: req.user,
      action: "discount.removed",
      entity_type: "order_discount",
      entity_id: rowId,
      details: { order_id: orderId, discount_id: dr.rows[0].discount_id, discount_total_after: totalDiscount },
    });

    await client.query("COMMIT");

    const updatedOrder = await pool.query(
      "SELECT grand_total, payment_status FROM orders WHERE id = $1 AND restaurant_id = $2",
      [orderId, req.restaurant_id]
    );

    res.json({
      message: "discount removed",
      order: {
        id: orderId,
        grand_total: updatedOrder.rows[0].grand_total,
        payment_status: updatedOrder.rows[0].payment_status,
      },
    });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  } finally {
    client.release();
  }
}

module.exports = { createDiscount, listDiscounts, validateDiscountCode, applyDiscount, removeDiscount };
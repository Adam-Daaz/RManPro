"use strict";

const { handleError } = require("../lib/http-error");

const { pool } = require("../db/pool");
const { applyDiscountToLines } = require("../services/tax");
const { recordAudit } = require("../lib/audit");
const z = require("zod");

const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/u;

/**
 * The manager screen can build every promotion kind, so the server states what
 * each kind needs. A saved promotion that can never apply looks active in the
 * list and quietly does nothing, which is worse than a rejected form.
 * Returns an English message (the API error text is not shown to guests).
 */
function promotionProblem(promo) {
  const kind = promo.promotion_kind || "manual";
  if (promo.start_time && !TIME_RE.test(String(promo.start_time))) {
    return "start_time must be HH:MM";
  }
  if (promo.end_time && !TIME_RE.test(String(promo.end_time))) {
    return "end_time must be HH:MM";
  }
  if (kind === "happy_hour") {
    if (!Array.isArray(promo.days_of_week) || promo.days_of_week.length === 0) {
      return "a happy hour needs at least one day of the week";
    }
    if (!promo.start_time || !promo.end_time) {
      return "a happy hour needs a start and an end time";
    }
  }
  if (kind === "bogo") {
    if (!promo.buy_qty || !promo.get_qty) {
      return "a buy-one-get-one promotion needs buy_qty and get_qty";
    }
    if (Number(promo.get_qty) > Number(promo.buy_qty)) {
      return "get_qty cannot be larger than buy_qty";
    }
  }
  if (kind === "combo" && !promo.applies_to) {
    return "a combo needs the menu item that triggers it";
  }
  if ((kind === "combo" || kind === "happy_hour" || kind === "bogo") && !promo.auto_apply) {
    return "this kind only works when auto_apply is on";
  }
  return null;
}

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
    auto_apply: z.boolean().optional(),
    days_of_week: z.array(z.number().int().min(0).max(6)).optional(),
    start_time: z.string().trim().optional(),
    end_time: z.string().trim().optional(),
    buy_qty: z.number().int().positive().optional(),
    get_qty: z.number().int().positive().optional(),
    promotion_kind: z.enum(["manual", "happy_hour", "bogo", "combo", "auto"]).optional(),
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
    const problem = promotionProblem(data);
    if (problem) {
      return res.status(400).json({ error: { code: "promotion_incomplete", message: problem } });
    }

    const insertResult = await pool.query(
      `INSERT INTO discounts (restaurant_id, code, name, type, value, scope, applies_to, min_order_total, max_discount, starts_at, ends_at, usage_limit, per_customer_limit, requires_approval_over, is_active, auto_apply, days_of_week, start_time, end_time, buy_qty, get_qty, promotion_kind)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, TRUE, $15, $16, $17, $18, $19, $20, $21)
       RETURNING id, code, name, type, value, scope, applies_to, min_order_total, max_discount, starts_at, ends_at, usage_limit, per_customer_limit, requires_approval_over, is_active, auto_apply, days_of_week, start_time, end_time, buy_qty, get_qty, promotion_kind, created_at`,
      [restaurantId, data.code || null, data.name, data.type, data.value, data.scope, data.applies_to || null, data.min_order_total, data.max_discount || null, data.starts_at || null, data.ends_at || null, data.usage_limit || null, data.per_customer_limit || null, data.requires_approval_over || null, data.auto_apply || false, data.days_of_week || null, data.start_time || null, data.end_time || null, data.buy_qty || null, data.get_qty || null, data.promotion_kind || "manual"]
    );

    res.status(201).json({ discount: insertResult.rows[0] });
  } catch (err) {
    handleError(res, err, req);
  }
}

/**
 * GET /api/discounts - List discounts with optional filters
 */
async function listDiscounts(req, res) {
  const { active, from, to } = req.query;
  const params = [req.restaurant_id];
  let query = `SELECT id, code, name, type, value, scope, applies_to, min_order_total, max_discount,
                      used_count, usage_limit, per_customer_limit, requires_approval_over,
                      is_active, auto_apply, days_of_week, start_time, end_time, buy_qty, get_qty,
                      promotion_kind, starts_at, ends_at, created_at
                 FROM discounts WHERE restaurant_id = $1`;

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
    handleError(res, err, req);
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
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

const UUID_RE_D = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u;

/**
 * PATCH /api/discounts/:id - Update a promotion definition
 */
async function updateDiscount(req, res) {
  const { id } = req.params;
  if (!UUID_RE_D.test(id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  }
  const schema = z.object({
    code: z.string().trim().optional(),
    name: z.string().trim().min(1).optional(),
    type: z.enum(["percent", "fixed", "free_item"]).optional(),
    value: z.number().nonnegative().optional(),
    scope: z.enum(["order", "item", "category"]).optional(),
    applies_to: z.string().trim().regex(UUID_RE_D).optional().nullable(),
    min_order_total: z.number().nonnegative().optional(),
    max_discount: z.number().nonnegative().optional().nullable(),
    starts_at: z.string().trim().optional().nullable(),
    ends_at: z.string().trim().optional().nullable(),
    usage_limit: z.number().int().positive().optional().nullable(),
    per_customer_limit: z.number().int().positive().optional().nullable(),
    requires_approval_over: z.number().nonnegative().optional().nullable(),
    is_active: z.boolean().optional(),
    auto_apply: z.boolean().optional(),
    days_of_week: z.array(z.number().int().min(0).max(6)).optional().nullable(),
    start_time: z.string().trim().optional().nullable(),
    end_time: z.string().trim().optional().nullable(),
    buy_qty: z.number().int().positive().optional().nullable(),
    get_qty: z.number().int().positive().optional().nullable(),
    promotion_kind: z.enum(["manual", "happy_hour", "bogo", "combo", "auto"]).optional(),
  });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid input", details: parsed.error.format() } });
  }
  const data = parsed.data;

  // Validate the promotion the update produces, not the patch: clearing a
  // happy-hour time or switching to combo must not leave a dead definition.
  // A plain rename, price change or off/on switch skips the check, so a
  // promotion saved before this rule existed can still be edited.
  const shapeFields = [
    "promotion_kind",
    "days_of_week",
    "start_time",
    "end_time",
    "buy_qty",
    "get_qty",
    "applies_to",
    "auto_apply",
  ];
  const touchesShape = shapeFields.some((key) => data[key] !== undefined);
  const before = await pool.query(
    `SELECT name, type, value, applies_to, auto_apply, days_of_week, start_time, end_time,
            buy_qty, get_qty, promotion_kind
       FROM discounts WHERE restaurant_id = $1 AND id = $2`,
    [req.restaurant_id, id.trim()]
  );
  if (before.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "discount not found" } });
  }
  const problem = touchesShape ? promotionProblem({ ...before.rows[0], ...data }) : null;
  if (problem) {
    return res.status(400).json({ error: { code: "promotion_incomplete", message: problem } });
  }

  const allowed = Object.keys(data).filter((k) => data[k] !== undefined);
  const updates = [];
  const params = [req.restaurant_id, id.trim()];
  let idx = 3;
  for (const k of allowed) {
    updates.push(`${k} = $${idx}`);
    params.push(data[k]);
    idx += 1;
  }
  if (updates.length === 0) {
    return res.status(400).json({ error: { code: "validation_error", message: "no fields to update" } });
  }
  updates.push("updated_at = now()");
  try {
    const result = await pool.query(
      `UPDATE discounts SET ${updates.join(", ")} WHERE restaurant_id = $1 AND id = $2 RETURNING *`,
      params
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "discount not found" } });
    }
    res.json({ discount: result.rows[0] });
  } catch (err) {
    handleError(res, err, req);
  }
}

/**
 * DELETE /api/discounts/:id - Disable (soft delete) a promotion
 */
async function deleteDiscount(req, res) {
  const { id } = req.params;
  if (!UUID_RE_D.test(id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  }
  const used = await pool.query("SELECT used_count FROM discounts WHERE id = $1 AND restaurant_id = $2", [id.trim(), req.restaurant_id]);
  if (used.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "discount not found" } });
  }
  if (Number(used.rows[0].used_count) > 0) {
    await pool.query("UPDATE discounts SET is_active = FALSE, updated_at = now() WHERE id = $1 AND restaurant_id = $2", [id.trim(), req.restaurant_id]);
    return res.json({ message: "discount disabled (used previously)" });
  }
  await pool.query("DELETE FROM discounts WHERE id = $1 AND restaurant_id = $2", [id.trim(), req.restaurant_id]);
  res.json({ message: "discount deleted" });
}

/**
 * Price every eligible automatic promotion for a set of lines, one after the
 * other, capped by what is left of the bill. The till's preview and the real
 * apply both call this, so what the cashier sees before paying is exactly what
 * gets charged.
 * Returns [{ id, name, type, value, promotion_kind, amount }].
 */
async function quoteAutoPromotions(client, { restaurantId, orderItems, grossTotal, appliedIds = [] }) {
  const candResult = await client.query(
    `SELECT id, name, type, value, scope, min_order_total, max_discount, promotion_kind,
            auto_apply, starts_at, ends_at, usage_limit, used_count,
            days_of_week, start_time, end_time, buy_qty, get_qty
       FROM discounts
      WHERE restaurant_id = $1 AND is_active = TRUE AND auto_apply = TRUE`,
    [restaurantId]
  );

  // category lookup for category-scoped promotions
  const itemIds = orderItems.map((i) => i.menu_item_id).filter(Boolean);
  const categoryByItem = {};
  if (itemIds.length > 0) {
    const catRes = await client.query(
      `SELECT id, category_id FROM menu_items WHERE id = ANY($1::uuid[]) AND restaurant_id = $2`,
      [itemIds, restaurantId]
    );
    for (const r of catRes.rows) categoryByItem[r.id] = r.category_id;
  }

  const now = new Date();
  const quote = [];
  let discountSoFar = 0;

  for (const d of candResult.rows) {
    if (appliedIds.includes(d.id)) continue;
    if (d.starts_at && new Date(d.starts_at) > now) continue;
    if (d.ends_at && new Date(d.ends_at) < now) continue;
    if (d.usage_limit !== null && d.used_count >= d.usage_limit) continue;
    if (d.days_of_week && Array.isArray(d.days_of_week) && d.days_of_week.length > 0) {
      if (!d.days_of_week.includes(now.getDay())) continue;
    }
    if (d.start_time && d.end_time) {
      const t = now.toTimeString().slice(0, 8);
      if (t < String(d.start_time).slice(0, 8) || t > String(d.end_time).slice(0, 8)) continue;
    }
    if (grossTotal < Number(d.min_order_total || 0)) continue;
    // scope enforcement
    if (d.scope === "item" && d.applies_to) {
      if (!orderItems.some((it) => it.menu_item_id === d.applies_to)) continue;
    }
    if (d.scope === "category" && d.applies_to) {
      const cats = orderItems.map((it) => categoryByItem[it.menu_item_id]);
      if (!cats.includes(d.applies_to)) continue;
    }
    // combo: applies_to must be a menu item present in the order
    if (d.promotion_kind === "combo" && d.applies_to) {
      if (!orderItems.some((it) => it.menu_item_id === d.applies_to)) continue;
    }

    let amount = 0;
    if (d.promotion_kind === "bogo" && d.buy_qty && d.get_qty) {
      // Free sets scale with the bought quantity: 3 x "buy 2 get 1" on one
      // line gives one free unit per set, priced at that line's unit price.
      const line = orderItems
        .filter((it) => it.status !== "cancelled" && Number(it.qty) >= Number(d.buy_qty))
        .sort((a, b) => Number(b.qty) - Number(a.qty))[0];
      if (!line) continue;
      const sets = Math.floor(Number(line.qty) / Number(d.buy_qty));
      amount = Number(line.unit_price) * Number(d.get_qty) * sets;
    } else if (d.type === "percent") {
      amount = Math.round(grossTotal * Number(d.value)) / 100;
    } else if (d.type === "fixed") {
      amount = Number(d.value);
    } else {
      continue;
    }
    if (d.max_discount !== null) amount = Math.min(amount, Number(d.max_discount));
    const remaining = grossTotal - discountSoFar;
    if (amount > remaining) amount = remaining;
    if (!Number.isFinite(amount) || amount <= 0) continue;

    discountSoFar += amount;
    quote.push({
      id: d.id,
      name: d.name,
      type: d.type,
      value: d.value,
      promotion_kind: d.promotion_kind,
      amount,
    });
  }
  return quote;
}

/**
 * POST /api/promotions/preview - What the till shows before the cashier pays.
 * Prices the cart's automatic promotions without creating or changing an order.
 */
async function previewPromotions(req, res) {
  const lineSchema = z.object({
    menu_item_id: z.string().trim().regex(UUID_RE_D),
    quantity: z.number().positive(),
    unit_price: z.number().nonnegative(),
  });
  const schema = z.object({
    // An unpaid order already exists: its stored lines are priced too, so the
    // cashier sees the real total before paying.
    order_id: z.string().trim().regex(UUID_RE_D).optional(),
    items: z.array(lineSchema).default([]),
  });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success || (!parsed.data.order_id && parsed.data.items.length === 0)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid input", details: parsed.success ? undefined : parsed.error.format() } });
  }

  const client = await pool.connect();
  try {
    const orderItems = [];
    let grossTotal = 0;
    let appliedIds = [];

    if (parsed.data.order_id) {
      const orderRes = await client.query(
        "SELECT id FROM orders WHERE id = $1 AND restaurant_id = $2",
        [parsed.data.order_id, req.restaurant_id]
      );
      if (orderRes.rows.length === 0) {
        return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
      }
      const lines = await client.query(
        `SELECT menu_item_id, qty, unit_price, COALESCE(modifier_delta, 0) AS modifier_delta,
                COALESCE(line_discount, 0) AS line_discount
           FROM order_items
          WHERE order_id = $1 AND restaurant_id = $2
            AND COALESCE(status, 'pending') <> 'cancelled'`,
        [parsed.data.order_id, req.restaurant_id]
      );
      for (const row of lines.rows) {
        orderItems.push({
          menu_item_id: row.menu_item_id,
          qty: Number(row.qty),
          unit_price: Number(row.unit_price),
          status: "pending",
        });
        grossTotal += Math.round(
          (Number(row.unit_price) * Number(row.qty) + Number(row.modifier_delta) - Number(row.line_discount)) * 100
        ) / 100;
      }
      // A promotion already on the order must not be priced twice.
      const applied = await client.query(
        "SELECT discount_id FROM order_discounts WHERE order_id = $1 AND restaurant_id = $2",
        [parsed.data.order_id, req.restaurant_id]
      );
      appliedIds = applied.rows.map((row) => row.discount_id);
    }

    for (const item of parsed.data.items) {
      orderItems.push({
        menu_item_id: item.menu_item_id,
        qty: item.quantity,
        unit_price: item.unit_price,
        status: "pending",
      });
      grossTotal += Math.round(Number(item.unit_price) * Number(item.quantity) * 100) / 100;
    }

    const quote = await quoteAutoPromotions(client, {
      restaurantId: req.restaurant_id,
      orderItems,
      grossTotal,
      appliedIds,
    });
    res.json({
      base_total: grossTotal,
      discount_total: quote.reduce((sum, promo) => sum + promo.amount, 0),
      promotions: quote.map((promo) => ({
        id: promo.id,
        name: promo.name,
        promotion_kind: promo.promotion_kind,
        amount: promo.amount,
      })),
    });
  } catch (err) {
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

/**
 * POST /api/orders/:id/promotions/auto-apply - Apply eligible auto promotions
 */
async function autoApplyPromotions(req, res) {
  const orderId = req.params.id;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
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

    const baseResult = await client.query(
      `SELECT COUNT(*)::int AS lines,
              COALESCE(SUM(ROUND(unit_price * qty + COALESCE(modifier_delta, 0) - COALESCE(line_discount, 0), 2)), 0) AS gross
         FROM order_items
        WHERE order_id = $1 AND restaurant_id = $2
          AND COALESCE(status, 'pending') <> 'cancelled'`,
      [orderId, req.restaurant_id]
    );
    const base = baseResult.rows[0];
    const grossTotal =
      base.lines > 0
        ? Number(base.gross)
        : Number(order.subtotal || 0) + Number(order.tax_amount || 0) + Number(order.discount_total || 0);

    const itemsResult = await client.query(
      `SELECT menu_item_id, qty, unit_price, status
         FROM order_items WHERE order_id = $1 AND restaurant_id = $2`,
      [orderId, req.restaurant_id]
    );
    const appliedRes = await client.query(
      "SELECT discount_id FROM order_discounts WHERE order_id = $1 AND restaurant_id = $2 AND discount_id IS NOT NULL",
      [orderId, req.restaurant_id]
    );
    const quote = await quoteAutoPromotions(client, {
      restaurantId: req.restaurant_id,
      orderItems: itemsResult.rows,
      grossTotal,
      appliedIds: appliedRes.rows.map((row) => row.discount_id),
    });

    const actorId = req.user ? req.user.sub : null;
    const applied = [];
    for (const promo of quote) {
      await client.query(
        `INSERT INTO order_discounts (restaurant_id, order_id, discount_id, type, value, amount, reason, applied_by, approved_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          order.restaurant_id,
          orderId,
          promo.id,
          promo.type,
          promo.value,
          promo.amount,
          promo.name || "auto promotion",
          actorId,
          null,
        ]
      );
      await client.query("UPDATE discounts SET used_count = used_count + 1 WHERE id = $1 AND restaurant_id = $2", [promo.id, req.restaurant_id]);
      applied.push(promo.id);
    }

    // recompute
    const discountsResult = await client.query(
      `SELECT COALESCE(SUM(amount), 0) AS total_discount FROM order_discounts WHERE order_id = $1 AND restaurant_id = $2`,
      [orderId, req.restaurant_id]
    );
    const totalDiscount = Number(discountsResult.rows[0].total_discount || 0);
    await client.query("UPDATE orders SET discount_total = $1, updated_at = now() WHERE id = $2 AND restaurant_id = $3", [totalDiscount, orderId, req.restaurant_id]);
    await applyDiscountToLines(client, { orderId, restaurantId: req.restaurant_id, discountTotal: totalDiscount });
    await client.query("SELECT recalc_order_total($1)", [orderId]);
    await client.query("SELECT recalc_order_payment_status($1)", [orderId]);

    // The till pays the stored total, so it needs the totals the promotions
    // produced without a second round trip.
    const totals = await client.query(
      "SELECT grand_total, discount_total FROM orders WHERE id = $1 AND restaurant_id = $2",
      [orderId, req.restaurant_id]
    );

    await client.query("COMMIT");
    res.json({
      applied,
      count: applied.length,
      order: {
        id: orderId,
        grand_total: totals.rows[0].grand_total,
        discount_total: totals.rows[0].discount_total,
      },
    });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

module.exports = {
  createDiscount,
  listDiscounts,
  validateDiscountCode,
  applyDiscount,
  removeDiscount,
  updateDiscount,
  deleteDiscount,
  autoApplyPromotions,
  previewPromotions,
};
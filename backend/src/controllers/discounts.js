"use strict";

const { pool } = require("../db/pool");
const { withTransaction } = require("../db/tx");
const { badRequest, notFound, conflict, forbidden } = require("../lib/http-error");
const { lockOrder, loadOrder } = require("../services/orders");
const { verifyApprover } = require("../services/approvals");
const { eligibleNet, computeAmount, reallocateDiscounts } = require("../services/discounts");

const APPROVER_ROLES = ["manager", "admin"];
const CASHIER_MANUAL_LIMIT_PCT = 10; // خصم يدوي أكبر من 10% من القابل للخصم يحتاج اعتماد مدير

const DISCOUNT_COLUMNS = `id, code, name, type, value, scope, applies_to, min_order_total, max_discount,
  starts_at, ends_at, usage_limit, used_count, per_customer_limit, requires_approval_over, is_active`;

/* ── إدارة تعريفات الخصم (مدير) ── */
async function listDiscounts(req, res) {
  const onlyActive = req.query.active === "true";
  const { rows } = await pool.query(
    `SELECT ${DISCOUNT_COLUMNS} FROM discounts WHERE restaurant_id = $1 ${onlyActive ? "AND is_active" : ""} ORDER BY created_at DESC`,
    [req.restaurant_id]
  );
  res.json({ discounts: rows });
}

async function createDiscount(req, res) {
  const b = req.body;
  const { rows } = await pool.query(
    `INSERT INTO discounts (restaurant_id, code, name, type, value, scope, applies_to, min_order_total, max_discount,
                            starts_at, ends_at, usage_limit, per_customer_limit, requires_approval_over, is_active)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING ${DISCOUNT_COLUMNS}`,
    [
      req.restaurant_id, b.code, b.name, b.type, b.value, b.scope, b.applies_to ?? null, b.min_order_total, b.max_discount ?? null,
      b.starts_at ?? null, b.ends_at ?? null, b.usage_limit ?? null, b.per_customer_limit ?? null, b.requires_approval_over ?? null, b.is_active,
    ]
  );
  res.status(201).json({ discount: rows[0] });
}

async function updateDiscount(req, res) {
  const allowed = ["name", "type", "value", "scope", "applies_to", "min_order_total", "max_discount", "starts_at", "ends_at",
    "usage_limit", "per_customer_limit", "requires_approval_over", "is_active"];
  const keys = Object.keys(req.body).filter((k) => allowed.includes(k));
  if (!keys.length) throw badRequest("no fields to update");
  const sets = keys.map((k, i) => `${k} = $${i + 3}`).join(", ");
  const { rows } = await pool.query(
    `UPDATE discounts SET ${sets} WHERE id = $1 AND restaurant_id = $2 RETURNING ${DISCOUNT_COLUMNS}`,
    [req.params.id, req.restaurant_id, ...keys.map((k) => req.body[k])]
  );
  if (!rows[0]) throw notFound("discount not found");
  res.json({ discount: rows[0] });
}

// لا حذف فعلي: التعطيل يحفظ تاريخ الخصومات المطبّقة على الطلبات
async function deactivateDiscount(req, res) {
  const { rowCount } = await pool.query("UPDATE discounts SET is_active = false WHERE id = $1 AND restaurant_id = $2", [
    req.params.id, req.restaurant_id,
  ]);
  if (!rowCount) throw notFound("discount not found");
  res.status(204).send();
}

/* ── صلاحية الخصم على طلب ── */
async function findByCode(db, restaurantId, code) {
  const { rows } = await db.query(
    `SELECT ${DISCOUNT_COLUMNS}, (starts_at IS NULL OR starts_at <= now()) AS started, (ends_at IS NULL OR ends_at >= now()) AS not_ended
       FROM discounts WHERE restaurant_id = $1 AND code = $2`,
    [restaurantId, code]
  );
  return rows[0] || null;
}

/** يرجع سبب عدم الصلاحية أو null. */
async function unusableReason(db, d, order) {
  if (!d || !d.is_active) return "discount code not found or inactive";
  if (!d.started) return "discount has not started yet";
  if (!d.not_ended) return "discount has expired";
  if (d.usage_limit !== null && d.used_count >= d.usage_limit) return "discount usage limit reached";
  if (order && Number(order.subtotal) < Number(d.min_order_total)) return `minimum order total is ${d.min_order_total}`;
  if (order && d.per_customer_limit !== null && order.customer_id) {
    const { rows } = await db.query(
      `SELECT COUNT(*)::int AS n FROM order_discounts od JOIN orders o ON o.id = od.order_id
        WHERE od.discount_id = $1 AND o.customer_id = $2 AND o.id <> $3`,
      [d.id, order.customer_id, order.id]
    );
    if (rows[0].n >= d.per_customer_limit) return "customer usage limit reached";
  }
  return null;
}

/* ── GET /api/discounts/validate?code=&order_id= ── */
async function validateDiscount(req, res) {
  const code = String(req.query.code || "").trim().toUpperCase();
  if (!code) throw badRequest("code is required");
  const d = await findByCode(pool, req.restaurant_id, code);

  let order = null;
  if (req.query.order_id) {
    const { rows } = await pool.query("SELECT id, subtotal, customer_id FROM orders WHERE id = $1 AND restaurant_id = $2", [
      req.query.order_id, req.restaurant_id,
    ]);
    if (!rows[0]) throw notFound("order not found");
    order = rows[0];
  }
  const reason = await unusableReason(pool, d, order);
  if (reason) return res.json({ valid: false, reason });

  const result = { valid: true, discount: { id: d.id, code: d.code, name: d.name, type: d.type, value: d.value, scope: d.scope } };
  if (order) {
    const net = await eligibleNet(pool, order.id, { scope: d.scope, appliesTo: d.applies_to });
    result.amount = computeAmount({ type: d.type, value: d.value, eligible: net, maxDiscount: d.max_discount });
  }
  res.json(result);
}

/* ── POST /api/orders/:id/discounts ── */
async function applyOrderDiscount(req, res) {
  const b = req.body;
  const role = req.user.role;

  const out = await withTransaction(async (client) => {
    const order = await lockOrder(client, req.restaurant_id, req.params.id);
    if (["paid", "cancelled"].includes(order.status) || order.payment_status !== "unpaid") {
      throw badRequest("discounts can only be applied to unpaid, open orders");
    }
    const splits = await client.query("SELECT 1 FROM order_splits WHERE order_id = $1 AND status <> 'void' LIMIT 1", [order.id]);
    if (splits.rows[0]) throw badRequest("cancel the split plan before changing discounts");

    if (b.order_item_id) {
      const it = await client.query("SELECT id FROM order_items WHERE id = $1 AND order_id = $2", [b.order_item_id, order.id]);
      if (!it.rows[0]) throw badRequest("order item not found on this order");
    }

    let def = null;
    let type = b.type;
    let value = b.value;
    let target = { orderItemId: b.order_item_id, scope: "order", appliesTo: null };
    if (b.code) {
      def = await findByCode(client, req.restaurant_id, b.code);
      const reason = await unusableReason(client, def, order);
      if (reason) throw badRequest(reason, "discount_invalid");
      type = def.type;
      value = def.value;
      target = { orderItemId: b.order_item_id, scope: def.scope, appliesTo: def.applies_to };
    }

    const net = await eligibleNet(client, order.id, target);
    const amount = computeAmount({ type, value, eligible: net, maxDiscount: def?.max_discount });
    if (amount <= 0) throw badRequest("nothing left to discount on the selected items");

    // الاعتماد: المدير/الأدمن بأنفسهم؛ الكاشير فوق السقف يحتاج اعتماد مدير بكلمة سره
    let approvedBy = APPROVER_ROLES.includes(role) ? req.user.sub : null;
    const overLimit = def
      ? def.requires_approval_over !== null && amount > Number(def.requires_approval_over)
      : (amount / net) * 100 > CASHIER_MANUAL_LIMIT_PCT;
    if (!APPROVER_ROLES.includes(role) && overLimit) {
      approvedBy = (await verifyApprover(client, req.restaurant_id, b.approver_phone, b.approver_secret, "discount_limit")).id;
    }

    if (def) {
      const bumped = await client.query(
        "UPDATE discounts SET used_count = used_count + 1 WHERE id = $1 AND (usage_limit IS NULL OR used_count < usage_limit) RETURNING id",
        [def.id]
      );
      if (!bumped.rows[0]) throw conflict("discount usage limit reached", "discount_invalid");
    }

    const { rows } = await client.query(
      `INSERT INTO order_discounts (restaurant_id, order_id, order_item_id, discount_id, type, value, amount, reason, applied_by, approved_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, order_item_id, discount_id, type, value, amount, reason, applied_by, approved_by, created_at`,
      [req.restaurant_id, order.id, b.order_item_id || null, def?.id || null, type, value, amount, b.reason || def?.name || null, req.user.sub, approvedBy]
    );
    await reallocateDiscounts(client, order.id);
    return { discount: rows[0], order: await loadOrder(client, req.restaurant_id, order.id) };
  });
  res.status(201).json(out);
}

/* ── DELETE /api/orders/:id/discounts/:rowId ── */
async function removeOrderDiscount(req, res) {
  const out = await withTransaction(async (client) => {
    const order = await lockOrder(client, req.restaurant_id, req.params.id);
    if (["paid", "cancelled"].includes(order.status) || order.payment_status !== "unpaid") {
      throw badRequest("discounts can only be removed from unpaid, open orders");
    }
    const splits = await client.query("SELECT 1 FROM order_splits WHERE order_id = $1 AND status <> 'void' LIMIT 1", [order.id]);
    if (splits.rows[0]) throw badRequest("cancel the split plan before changing discounts");
    const { rows } = await client.query("SELECT id, discount_id, applied_by FROM order_discounts WHERE id = $1 AND order_id = $2", [
      req.params.rowId, order.id,
    ]);
    const row = rows[0];
    if (!row) throw notFound("discount not found on this order");
    if (!APPROVER_ROLES.includes(req.user.role) && row.applied_by !== req.user.sub) {
      throw forbidden("only a manager can remove a discount applied by someone else");
    }
    await client.query("DELETE FROM order_discounts WHERE id = $1", [row.id]);
    if (row.discount_id) await client.query("UPDATE discounts SET used_count = GREATEST(used_count - 1, 0) WHERE id = $1", [row.discount_id]);
    await reallocateDiscounts(client, order.id);
    return { order: await loadOrder(client, req.restaurant_id, order.id) };
  });
  res.json(out);
}

module.exports = {
  listDiscounts, createDiscount, updateDiscount, deactivateDiscount, validateDiscount, applyOrderDiscount, removeOrderDiscount,
};

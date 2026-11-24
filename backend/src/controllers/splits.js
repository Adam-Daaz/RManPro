"use strict";

const { pool } = require("../db/pool");
const { withTransaction } = require("../db/tx");
const { badRequest, notFound, conflict } = require("../lib/http-error");
const { lockOrder, loadOrder, readSplits, setOrderStatus, freeTableIfIdle } = require("../services/orders");
const { recordPayment } = require("../services/payments");
const { reallocateDiscounts } = require("../services/discounts");

const CLOSED = ["paid", "cancelled"];
const cents = (n) => Math.round(Number(n) * 100);

async function activeSplitCount(db, orderId) {
  const { rows } = await db.query("SELECT COUNT(*)::int AS n FROM order_splits WHERE order_id = $1 AND status <> 'void'", [orderId]);
  return rows[0].n;
}

// ── POST /api/orders/:id/splits ──────────────────────────────────────────────
async function createSplits(req, res) {
  const { parts, amounts, groups } = req.body;

  const splits = await withTransaction(async (client) => {
    const order = await lockOrder(client, req.restaurant_id, req.params.id);
    if (CLOSED.includes(order.status) || order.payment_status !== "unpaid") {
      throw badRequest("only unpaid, open orders can be split");
    }
    const grand = cents(order.grand_total);
    if (grand <= 0) throw badRequest("order total is zero");
    if (await activeSplitCount(client, order.id)) throw conflict("order is already split: cancel the split plan first");

    let plan; // [{ label, cents, itemIds? }]
    if (parts) {
      const base = Math.floor(grand / parts);
      plan = Array.from({ length: parts }, (_, i) => ({ cents: i === parts - 1 ? grand - base * (parts - 1) : base }));
    } else if (amounts) {
      plan = amounts.map((a) => ({ cents: cents(a) }));
      if (plan.reduce((t, p) => t + p.cents, 0) !== grand) {
        throw badRequest(`amounts must add up to the order total (${(grand / 100).toFixed(2)})`);
      }
    } else {
      const { rows: items } = await client.query(
        "SELECT id, line_total, line_discount, line_tax_amount FROM order_items WHERE order_id = $1",
        [order.id]
      );
      const assigned = groups.flatMap((g) => g.item_ids);
      const ids = new Set(items.map((i) => i.id));
      if (assigned.length !== new Set(assigned).size || assigned.length !== ids.size || assigned.some((id) => !ids.has(id))) {
        throw badRequest("every order item must appear in exactly one group");
      }
      const gross = new Map(items.map((i) => [i.id, cents(i.line_total) - cents(i.line_discount) + cents(i.line_tax_amount)]));
      plan = groups.map((g) => ({ label: g.label, itemIds: g.item_ids, cents: g.item_ids.reduce((t, id) => t + gross.get(id), 0) }));
      // فروق على مستوى الطلب (خدمة/توصيل/تقريب) تُضاف على آخر جزء ليطابق المجموع الإجمالي بالهللة
      plan[plan.length - 1].cents += grand - plan.reduce((t, p) => t + p.cents, 0);
    }

    const labels = plan.map((p, i) => p.label || `شخص ${i + 1}`);
    if (new Set(labels).size !== labels.length) throw badRequest("split labels must be unique");

    for (const [i, p] of plan.entries()) {
      const { rows } = await client.query(
        "INSERT INTO order_splits (restaurant_id, order_id, label, amount_due) VALUES ($1, $2, $3, $4) RETURNING id",
        [req.restaurant_id, order.id, labels[i], p.cents / 100]
      );
      if (p.itemIds) await client.query("UPDATE order_items SET split_id = $1 WHERE id = ANY($2::uuid[])", [rows[0].id, p.itemIds]);
    }
    return readSplits(client, order.id);
  });
  res.status(201).json({ splits });
}

// ── GET /api/orders/:id/splits ───────────────────────────────────────────────
async function listSplits(req, res) {
  const owned = await pool.query("SELECT id FROM orders WHERE id = $1 AND restaurant_id = $2", [req.params.id, req.restaurant_id]);
  if (!owned.rows[0]) throw notFound("order not found");
  const splits = await readSplits(pool, req.params.id);
  const sum = (pred) => splits.filter(pred).reduce((t, s) => t + Number(s.amount_due), 0);
  res.json({ splits, totals: { due: sum((s) => s.status === "open"), paid: sum((s) => s.status === "paid") } });
}

// ── POST /api/orders/:id/splits/:splitId/pay ─────────────────────────────────
async function paySplit(req, res) {
  const key = req.get("Idempotency-Key");
  if (!key || key.length < 8) throw badRequest("Idempotency-Key header is required (min 8 chars)");

  const out = await withTransaction(async (client) => {
    const order = await lockOrder(client, req.restaurant_id, req.params.id);
    const { rows } = await client.query("SELECT * FROM order_splits WHERE id = $1 AND order_id = $2 FOR UPDATE", [req.params.splitId, order.id]);
    const split = rows[0];
    if (!split) throw notFound("split not found");
    if (split.status === "void") throw badRequest("this split was voided");

    const result = await recordPayment(client, {
      order, amount: split.amount_due, tip: req.body.tip_amount, method: req.body.payment_method, idempotencyKey: key, user: req.user,
    });

    if (result.replayed) {
      const used = await client.query("SELECT id FROM order_splits WHERE payment_id = $1", [result.payment.id]);
      if (used.rows[0] && used.rows[0].id !== split.id) throw conflict("this Idempotency-Key was already used for another split", "idempotency_conflict");
      if (split.status === "open" && !used.rows[0]) {
        throw conflict("payment exists for this key but the split is still open", "idempotency_conflict");
      }
    } else {
      if (split.status === "paid") throw conflict("split is already paid");
      await client.query("UPDATE order_splits SET status = 'paid', payment_id = $2, paid_at = now() WHERE id = $1", [split.id, result.payment.id]);
    }
    return { replayed: result.replayed, payment: result.payment, splits: await readSplits(client, order.id), order: await loadOrder(client, req.restaurant_id, order.id) };
  });
  if (out.replayed) res.set("Idempotent-Replay", "true");
  res.status(out.replayed ? 200 : 201).json(out);
}

// ── DELETE /api/orders/:id/splits/:splitId — إلغاء خطة التقسيم قبل أي دفع ─────
async function cancelSplits(req, res) {
  const out = await withTransaction(async (client) => {
    const order = await lockOrder(client, req.restaurant_id, req.params.id);
    const target = await client.query("SELECT id FROM order_splits WHERE id = $1 AND order_id = $2", [req.params.splitId, order.id]);
    if (!target.rows[0]) throw notFound("split not found");
    const paid = await client.query("SELECT 1 FROM order_splits WHERE order_id = $1 AND status = 'paid' LIMIT 1", [order.id]);
    if (paid.rows[0]) throw conflict("a split is already paid: the split plan can no longer be cancelled");
    await client.query("UPDATE order_items SET split_id = NULL WHERE order_id = $1", [order.id]);
    const { rowCount } = await client.query("DELETE FROM order_splits WHERE order_id = $1", [order.id]);
    return { cancelled: rowCount };
  });
  res.json(out);
}

// ── POST /api/orders/:id/merge — دمج بنود طلب آخر غير مدفوع ─────────────────
async function mergeOrder(req, res) {
  const targetId = req.params.id;
  const sourceId = req.body.source_order_id;
  if (targetId === sourceId) throw badRequest("cannot merge an order into itself");

  const merged = await withTransaction(async (client) => {
    const { rows } = await client.query(
      "SELECT * FROM orders WHERE id = ANY($1::uuid[]) AND restaurant_id = $2 ORDER BY id FOR UPDATE",
      [[targetId, sourceId], req.restaurant_id]
    );
    const target = rows.find((o) => o.id === targetId);
    const source = rows.find((o) => o.id === sourceId);
    if (!target || !source) throw notFound("order not found");

    for (const o of [target, source]) {
      if (CLOSED.includes(o.status) || o.payment_status !== "unpaid") throw badRequest("only unpaid, open orders can be merged");
      if (await activeSplitCount(client, o.id)) throw badRequest("orders with a split plan cannot be merged");
    }
    // نفس الحالة حتى لا يُخصم المخزون مرتين أو يُفلت، ونفس الوردية
    if (target.status !== source.status) throw badRequest("both orders must have the same status to be merged");
    if ((target.shift_id || null) !== (source.shift_id || null)) throw badRequest("orders belong to different shifts");
    const disc = await client.query("SELECT 1 FROM order_discounts WHERE order_id = $1 LIMIT 1", [source.id]);
    if (disc.rows[0]) throw conflict("remove the discounts from the source order before merging");

    await client.query("UPDATE order_items SET order_id = $1 WHERE order_id = $2", [target.id, source.id]);
    await client.query("SELECT recalc_order_total($1)", [source.id]);
    await client.query("SELECT recalc_order_total($1)", [target.id]);
    await reallocateDiscounts(client, target.id);

    await setOrderStatus(client, { order: source, toStatus: "cancelled", user: req.user, note: `merged into order #${target.order_number}` });
    await client.query("UPDATE orders SET notes = COALESCE(notes || E'\\n', '') || $2 WHERE id = $1", [target.id, `دُمج الطلب #${source.order_number}`]);
    return loadOrder(client, req.restaurant_id, target.id);
  });
  res.json({ order: merged });
}

// ── POST /api/orders/:id/transfer — نقل الطلب لطاولة أخرى ───────────────────
async function transferOrder(req, res) {
  const moved = await withTransaction(async (client) => {
    const order = await lockOrder(client, req.restaurant_id, req.params.id);
    if (CLOSED.includes(order.status)) throw badRequest("a closed order cannot be moved");
    if (order.table_id === req.body.table_id) throw badRequest("order is already on this table");

    const { rows } = await client.query(
      "SELECT id, table_number, status FROM tables WHERE id = $1 AND restaurant_id = $2 AND is_active = true",
      [req.body.table_id, req.restaurant_id]
    );
    const table = rows[0];
    if (!table) throw badRequest("table not found");
    if (["reserved", "cleaning"].includes(table.status)) throw badRequest(`table is ${table.status}`);

    const old = order.table_id
      ? (await client.query("SELECT table_number FROM tables WHERE id = $1", [order.table_id])).rows[0]?.table_number
      : null;
    await client.query("UPDATE orders SET table_id = $2, notes = COALESCE(notes || E'\\n', '') || $3 WHERE id = $1", [
      order.id, table.id, `نُقل من طاولة ${old ?? "—"} إلى ${table.table_number}`,
    ]);
    await client.query("UPDATE tables SET status = 'occupied' WHERE id = $1 AND status = 'free'", [table.id]);
    await freeTableIfIdle(client, order.table_id);
    return loadOrder(client, req.restaurant_id, order.id);
  });
  res.json({ order: moved });
}

module.exports = { createSplits, listSplits, paySplit, cancelSplits, mergeOrder, transferOrder };

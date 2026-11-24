"use strict";

const { pool } = require("../db/pool");
const { withTransaction } = require("../db/tx");
const { badRequest } = require("../lib/http-error");
const { round2, priceLine, setOrderStatus, lockOrder, loadOrder, readSplits, ORDER_COLUMNS } = require("../services/orders");
const { recordPayment } = require("../services/payments");

// تسلسل الحالات للطلب على الطاولة (docs/PROJECT_GUIDE.md §Orders). الديليفري له مساره الخاص لاحقًا.
const NEXT_STATUS = {
  pending: ["confirmed"],
  confirmed: ["preparing"],
  preparing: ["ready"],
  ready: ["served"],
  served: ["paid"],
};
const TERMINAL = ["paid", "cancelled", "delivered", "failed"];


// ── POST /api/orders ─────────────────────────────────────────────────────────
async function createOrder(req, res) {
  const { restaurant_id: restaurantId, user, body } = req;

  const { order, replayed } = await withTransaction(async (client) => {
    // طلب أوفلاين أُعيد إرساله: نعيد نفس الطلب بدل تكراره
    if (body.client_uuid) {
      const dup = await client.query(
        "SELECT id FROM orders WHERE restaurant_id = $1 AND client_uuid = $2",
        [restaurantId, body.client_uuid]
      );
      if (dup.rows[0]) return { order: await loadOrder(client, restaurantId, dup.rows[0].id), replayed: true };
    }

    const { rows: rest } = await client.query(
      "SELECT tax_mode, tax_rate FROM restaurants WHERE id = $1",
      [restaurantId]
    );
    const { tax_mode: taxMode } = rest[0];
    const taxRate = Number(rest[0].tax_rate);

    if (body.table_id) {
      const t = await client.query(
        "SELECT id FROM tables WHERE id = $1 AND restaurant_id = $2 AND is_active = true",
        [body.table_id, restaurantId]
      );
      if (!t.rows[0]) throw badRequest("table not found");
    }

    // العميل (اختياري): بالمعرّف أو بالجوال، ويُنشأ إن لم يوجد
    let customerId = null;
    if (body.customer_id) {
      const c = await client.query("SELECT id FROM customers WHERE id = $1 AND restaurant_id = $2", [
        body.customer_id,
        restaurantId,
      ]);
      if (!c.rows[0]) throw badRequest("customer not found");
      customerId = c.rows[0].id;
    } else if (body.customer_phone) {
      const c = await client.query("SELECT id FROM customers WHERE restaurant_id = $1 AND phone = $2", [
        restaurantId,
        body.customer_phone,
      ]);
      customerId = c.rows[0]
        ? c.rows[0].id
        : (
            await client.query(
              "INSERT INTO customers (restaurant_id, phone) VALUES ($1, $2) RETURNING id",
              [restaurantId, body.customer_phone]
            )
          ).rows[0].id;
    }

    // الأصناف والإضافات من القاعدة (مصدر السعر)
    const menuIds = [...new Set(body.items.map((i) => i.menu_item_id))];
    const { rows: menuRows } = await client.query(
      `SELECT id, name, price, is_available, is_active FROM menu_items
        WHERE restaurant_id = $1 AND id = ANY($2::uuid[])`,
      [restaurantId, menuIds]
    );
    const menu = new Map(menuRows.map((m) => [m.id, m]));

    const modIds = [...new Set(body.items.flatMap((i) => i.modifiers))];
    const modMap = new Map();
    if (modIds.length > 0) {
      const { rows } = await client.query(
        `SELECT id, group_id, name, price_delta, is_available FROM modifiers
          WHERE restaurant_id = $1 AND id = ANY($2::uuid[])`,
        [restaurantId, modIds]
      );
      rows.forEach((m) => modMap.set(m.id, m));
    }

    // المجموعات المرتبطة بكل صنف (مع تجاوزات الحدّ الأدنى/الأقصى) للتحقق من الإضافات المختارة
    const { rows: linkRows } = await client.query(
      `SELECT l.menu_item_id, g.id AS group_id, g.name, g.required,
              COALESCE(l.min_select_override, g.min_select) AS min_select,
              COALESCE(l.max_select_override, g.max_select) AS max_select
         FROM menu_item_modifier_groups l
         JOIN modifier_groups g ON g.id = l.group_id AND g.is_active
        WHERE l.restaurant_id = $1 AND l.menu_item_id = ANY($2::uuid[])`,
      [restaurantId, menuIds]
    );
    const groupsByItem = new Map();
    for (const row of linkRows) {
      if (!groupsByItem.has(row.menu_item_id)) groupsByItem.set(row.menu_item_id, []);
      groupsByItem.get(row.menu_item_id).push(row);
    }

    let priceMismatch = false;
    const lines = body.items.map((item, index) => {
      const m = menu.get(item.menu_item_id);
      if (!m) throw badRequest("menu item not found");
      if (!m.is_active || !m.is_available) throw badRequest(`menu item unavailable: ${m.name}`);

      let unitPrice = Number(m.price);
      if (body.client_uuid && item.unit_price !== undefined && round2(item.unit_price) !== round2(unitPrice)) {
        unitPrice = item.unit_price; // سعر الجهاز (أوفلاين) يُحفظ ويُعلَّم الطلب
        priceMismatch = true;
      }

      const mods = item.modifiers.map((id) => {
        const mod = modMap.get(id);
        if (!mod || !mod.is_available) throw badRequest("modifier not found or unavailable");
        return mod;
      });
      const itemGroups = groupsByItem.get(m.id) || [];
      const picked = new Map();
      for (const mod of mods) {
        if (!itemGroups.some((g) => g.group_id === mod.group_id)) {
          throw badRequest(`modifier "${mod.name}" is not allowed for "${m.name}"`);
        }
        picked.set(mod.group_id, (picked.get(mod.group_id) || 0) + 1);
      }
      for (const g of itemGroups) {
        const n = picked.get(g.group_id) || 0;
        if (n < g.min_select) throw badRequest(`"${m.name}": choose at least ${g.min_select} from "${g.name}"`);
        if (g.max_select !== null && n > g.max_select) {
          throw badRequest(`"${m.name}": choose at most ${g.max_select} from "${g.name}"`);
        }
      }
      const modifierDelta = mods.reduce((sum, mod) => sum + Number(mod.price_delta), 0);
      const { lineTotal, lineTax } = priceLine({
        unitPrice,
        modifierDelta,
        qty: item.quantity,
        taxMode,
        taxRate,
      });
      return { item, m, unitPrice, mods, modifierDelta, lineTotal, lineTax, sortOrder: index };
    });

    const { rows: shift } = await client.query(
      "SELECT id FROM shifts WHERE staff_id = $1 AND status = 'open' ORDER BY opened_at DESC LIMIT 1",
      [user.sub]
    );

    const { rows: created } = await client.query(
      // order_number: IDENTITY في القاعدة (يُولَّد تلقائيًا)
      `INSERT INTO orders (restaurant_id, order_type, table_id, customer_id, shift_id,
                           created_by, notes, tax_mode, tax_rate, client_uuid, price_mismatch)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [
        restaurantId,
        body.order_type,
        body.table_id || null,
        customerId,
        shift[0]?.id || null,
        user.sub,
        body.notes || null,
        taxMode,
        taxRate,
        body.client_uuid || null,
        priceMismatch,
      ]
    );
    const orderId = created[0].id;

    for (const l of lines) {
      const { rows: oi } = await client.query(
        `INSERT INTO order_items (restaurant_id, order_id, menu_item_id, name_snapshot, unit_price, qty,
                                  modifier_delta, line_tax_rate, line_tax_amount, line_total, split_id, notes, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
        [
          restaurantId,
          orderId,
          l.m.id,
          l.m.name,
          l.unitPrice,
          l.item.quantity,
          l.modifierDelta,
          taxRate,
          l.lineTax,
          l.lineTotal,
          l.item.split_id || null,
          l.item.notes || null,
          l.sortOrder,
        ]
      );
      for (const mod of l.mods) {
        await client.query(
          `INSERT INTO order_item_modifiers (restaurant_id, order_item_id, modifier_id, name_snapshot, price_delta_snapshot)
           VALUES ($1, $2, $3, $4, $5)`,
          [restaurantId, oi[0].id, mod.id, mod.name, mod.price_delta]
        );
      }
    }

    if (body.table_id) {
      await client.query("UPDATE tables SET status = 'occupied' WHERE id = $1 AND status = 'free'", [body.table_id]);
    }
    await client.query(
      `INSERT INTO order_status_log (restaurant_id, order_id, from_status, to_status, changed_by, role_at_time, source)
       VALUES ($1, $2, NULL, 'pending', $3, $4, 'pos')`,
      [restaurantId, orderId, user.sub, user.role]
    );

    return { order: await loadOrder(client, restaurantId, orderId), replayed: false };
  });

  res.status(replayed ? 200 : 201).json({ order, replayed });
}

// ── GET /api/orders ──────────────────────────────────────────────────────────
async function listOrders(req, res) {
  const { status, table_id: tableId, date } = req.query;
  const limit = Math.min(Number(req.query.limit) || 50, 200);

  const where = ["o.restaurant_id = $1"];
  const params = [req.restaurant_id];
  if (status) {
    params.push(String(status).split(","));
    where.push(`o.status = ANY($${params.length}::text[])`);
  }
  if (tableId) {
    params.push(tableId);
    where.push(`o.table_id = $${params.length}`);
  }
  if (date) {
    params.push(date);
    where.push(`(o.created_at AT TIME ZONE (SELECT timezone FROM restaurants WHERE id = o.restaurant_id))::date = $${params.length}::date`);
  }
  params.push(limit);

  const { rows } = await pool.query(
    `SELECT ${ORDER_COLUMNS}, t.table_number,
            COALESCE((SELECT json_agg(json_build_object('id', oi.id, 'name', oi.name_snapshot, 'quantity', oi.qty, 'status', oi.status, 'notes', oi.notes,
                                    'modifiers', COALESCE((SELECT json_agg(m.name_snapshot) FROM order_item_modifiers m WHERE m.order_item_id = oi.id), '[]')) ORDER BY oi.sort_order)
                        FROM order_items oi WHERE oi.order_id = o.id), '[]') AS items
       FROM orders o LEFT JOIN tables t ON t.id = o.table_id
      WHERE ${where.join(" AND ")}
      ORDER BY o.created_at DESC LIMIT $${params.length}`,
    params
  );
  res.json({ orders: rows });
}

// ── GET /api/orders/:id ──────────────────────────────────────────────────────
async function getOrder(req, res) {
  const order = await loadOrder(pool, req.restaurant_id, req.params.id);
  const payments = await pool.query(
    `SELECT id, method, amount, tip_amount, status, created_at FROM payments WHERE order_id = $1 ORDER BY created_at`,
    [order.id]
  );
  const discounts = await pool.query(
    `SELECT od.id, od.type, od.value, od.amount, od.reason, od.order_item_id, d.code
       FROM order_discounts od LEFT JOIN discounts d ON d.id = od.discount_id
      WHERE od.order_id = $1 ORDER BY od.created_at, od.id`,
    [order.id]
  );
  const splits = await readSplits(pool, order.id);
  res.json({ order: { ...order, payments: payments.rows, discounts: discounts.rows, splits } });
}

// ── PATCH /api/orders/:id/status ─────────────────────────────────────────────
async function changeOrderStatus(req, res) {
  const { status: toStatus } = req.body;

  const order = await withTransaction(async (client) => {
    const current = await lockOrder(client, req.restaurant_id, req.params.id);

    if (TERMINAL.includes(current.status)) {
      throw badRequest(`order is already ${current.status}`);
    }
    if (toStatus === "cancelled") {
      if (current.payment_status !== "unpaid") throw badRequest("order has payments: refund it before cancelling");
    } else if (!(NEXT_STATUS[current.status] || []).includes(toStatus)) {
      throw badRequest(`cannot transition from "${current.status}" to "${toStatus}"`);
    }
    if (toStatus === "paid" && current.payment_status !== "paid") {
      throw badRequest("order is not fully paid");
    }

    await setOrderStatus(client, { order: current, toStatus, user: req.user });
    // دُفع الطلب مسبقًا ثم قُدِّم → يُغلق تلقائيًا
    if (toStatus === "served" && current.payment_status === "paid") {
      await setOrderStatus(client, { order: { ...current, status: "served" }, toStatus: "paid", user: req.user });
    }
    return loadOrder(client, req.restaurant_id, current.id);
  });

  res.json({ order });
}

// ── PATCH /api/orders/:id/pay ────────────────────────────────────────────────
async function payOrder(req, res) {
  const key = req.get("Idempotency-Key") || req.body.idempotency_key;
  if (!key || key.length < 8) throw badRequest("Idempotency-Key header is required (min 8 chars)");

  const result = await withTransaction(async (client) => {
    const order = await lockOrder(client, req.restaurant_id, req.params.id);
    const paid = await recordPayment(client, {
      order,
      amount: req.body.amount,
      method: req.body.payment_method,
      idempotencyKey: key,
      user: req.user,
    });
    return { paid, order: await loadOrder(client, req.restaurant_id, order.id) };
  });

  res.status(result.paid.replayed ? 200 : 201).json({
    order: result.order,
    payment: result.paid.payment,
    replayed: result.paid.replayed,
  });
}

// ── GET /api/orders/:id/status-history ───────────────────────────────────────
async function getOrderStatusHistory(req, res) {
  const { rows } = await pool.query(
    `SELECT id, from_status, to_status, changed_by, role_at_time, source, note, created_at
       FROM order_status_log WHERE order_id = $1 AND restaurant_id = $2 ORDER BY created_at, id`,
    [req.params.id, req.restaurant_id]
  );
  res.json({ order_id: req.params.id, history: rows });
}

module.exports = { createOrder, listOrders, getOrder, changeOrderStatus, payOrder, getOrderStatusHistory };

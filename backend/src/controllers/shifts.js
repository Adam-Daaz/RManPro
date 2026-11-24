"use strict";

const { pool } = require("../db/pool");
const { withTransaction } = require("../db/tx");
const { badRequest, notFound, conflict, forbidden } = require("../lib/http-error");

const MANAGER_ROLES = ["manager", "admin"];

/**
 * النقد المتوقع = الافتتاحي + المبيعات النقدية (مع الإكراميات النقدية) − المرتجعات النقدية المعتمدة
 * (docs/PROJECT_GUIDE.md §Shifts). المسحوبات النقدية غير مدعومة بعد (لا جدول لها).
 */
async function computeCash(db, shiftId) {
  const { rows } = await db.query(
    `SELECT s.opening_cash,
            COALESCE((SELECT SUM(p.amount + p.tip_amount) FROM payments p WHERE p.shift_id = s.id AND p.method = 'cash'), 0) AS cash_sales,
            COALESCE((SELECT SUM(r.amount) FROM refunds r WHERE r.shift_id = s.id AND r.refund_method = 'cash' AND r.status = 'approved'), 0) AS cash_refunds
       FROM shifts s WHERE s.id = $1`,
    [shiftId]
  );
  const r = rows[0];
  const expected = Number(r.opening_cash) + Number(r.cash_sales) - Number(r.cash_refunds);
  return {
    opening_cash: Number(r.opening_cash),
    cash_sales: Number(r.cash_sales),
    cash_refunds: Number(r.cash_refunds),
    expected_cash: Math.round(expected * 100) / 100,
  };
}

const SHIFT_COLUMNS = `s.id, s.staff_id, st.name AS staff_name, s.opened_at, s.closed_at, s.opening_cash,
  s.expected_cash, s.counted_cash, s.difference, s.status, s.notes, s.approved_by, s.approved_at`;

async function findShift(db, restaurantId, id) {
  const { rows } = await db.query(
    `SELECT ${SHIFT_COLUMNS} FROM shifts s JOIN staff st ON st.id = s.staff_id
      WHERE s.id = $1 AND s.restaurant_id = $2`,
    [id, restaurantId]
  );
  if (!rows[0]) throw notFound("shift not found");
  return rows[0];
}

// ── GET /api/shifts/current ──────────────────────────────────────────────────
async function currentShift(req, res) {
  const { rows } = await pool.query(
    `SELECT ${SHIFT_COLUMNS} FROM shifts s JOIN staff st ON st.id = s.staff_id
      WHERE s.staff_id = $1 AND s.status = 'open'`,
    [req.user.sub]
  );
  if (!rows[0]) return res.json({ shift: null });
  res.json({ shift: { ...rows[0], live: await computeCash(pool, rows[0].id) } });
}

// ── POST /api/shifts/open ────────────────────────────────────────────────────
async function openShift(req, res) {
  const existing = await pool.query("SELECT id FROM shifts WHERE staff_id = $1 AND status = 'open'", [req.user.sub]);
  if (existing.rows[0]) throw conflict("you already have an open shift", "shift_already_open");

  const { rows } = await pool.query(
    `INSERT INTO shifts (restaurant_id, staff_id, opening_cash) VALUES ($1, $2, $3) RETURNING id`,
    [req.restaurant_id, req.user.sub, req.body.opening_cash]
  );
  res.status(201).json({ shift: await findShift(pool, req.restaurant_id, rows[0].id) });
}

// ── POST /api/shifts/:id/close ───────────────────────────────────────────────
async function closeShift(req, res) {
  const { counted_cash: counted, notes } = req.body;

  const shift = await withTransaction(async (client) => {
    const { rows } = await client.query("SELECT * FROM shifts WHERE id = $1 AND restaurant_id = $2 FOR UPDATE", [
      req.params.id,
      req.restaurant_id,
    ]);
    const current = rows[0];
    if (!current) throw notFound("shift not found");
    if (current.status !== "open") throw conflict(`shift is already ${current.status}`, "shift_not_open");
    if (current.staff_id !== req.user.sub && !MANAGER_ROLES.includes(req.user.role)) {
      throw forbidden("you can only close your own shift");
    }

    const cash = await computeCash(client, current.id);
    const difference = Math.round((counted - cash.expected_cash) * 100) / 100;

    const { rows: rest } = await client.query("SELECT cash_difference_tolerance FROM restaurants WHERE id = $1", [req.restaurant_id]);
    if (Math.abs(difference) > Number(rest[0].cash_difference_tolerance) && !notes) {
      throw badRequest(
        `difference ${difference} exceeds the tolerance (${rest[0].cash_difference_tolerance}): notes are required`
      );
    }

    await client.query(
      // difference عمود مُولَّد في القاعدة (counted_cash − expected_cash) فلا يُكتب هنا
      `UPDATE shifts SET status = 'closed', closed_at = now(), counted_cash = $2, expected_cash = $3, notes = $4
        WHERE id = $1`,
      [current.id, counted, cash.expected_cash, notes || null]
    );
    return findShift(client, req.restaurant_id, current.id);
  });

  res.json({ shift });
}

// ── PATCH /api/shifts/:id/approve ────────────────────────────────────────────
async function approveShift(req, res) {
  const shift = await withTransaction(async (client) => {
    const { rows } = await client.query("SELECT status FROM shifts WHERE id = $1 AND restaurant_id = $2 FOR UPDATE", [
      req.params.id,
      req.restaurant_id,
    ]);
    if (!rows[0]) throw notFound("shift not found");
    if (rows[0].status !== "closed") throw conflict(`only a closed shift can be approved (current: ${rows[0].status})`);
    await client.query("UPDATE shifts SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1", [
      req.params.id,
      req.user.sub,
    ]);
    return findShift(client, req.restaurant_id, req.params.id);
  });
  res.json({ shift });
}

// ── GET /api/shifts ──────────────────────────────────────────────────────────
async function listShifts(req, res) {
  const where = ["s.restaurant_id = $1"];
  const params = [req.restaurant_id];
  if (req.query.from) {
    params.push(req.query.from);
    where.push(`s.opened_at >= $${params.length}::date`);
  }
  if (req.query.to) {
    params.push(req.query.to);
    where.push(`s.opened_at < ($${params.length}::date + 1)`);
  }
  if (!MANAGER_ROLES.includes(req.user.role)) {
    params.push(req.user.sub); // الكاشير يرى ورديّاته فقط
    where.push(`s.staff_id = $${params.length}`);
  } else if (req.query.staff_id) {
    params.push(req.query.staff_id);
    where.push(`s.staff_id = $${params.length}`);
  }

  const { rows } = await pool.query(
    `SELECT ${SHIFT_COLUMNS} FROM shifts s JOIN staff st ON st.id = s.staff_id
      WHERE ${where.join(" AND ")} ORDER BY s.opened_at DESC LIMIT 200`,
    params
  );
  res.json({ shifts: rows });
}

// ── GET /api/shifts/:id ──────────────────────────────────────────────────────
async function getShift(req, res) {
  const shift = await findShift(pool, req.restaurant_id, req.params.id);
  if (shift.staff_id !== req.user.sub && !MANAGER_ROLES.includes(req.user.role)) {
    throw forbidden("not your shift");
  }
  const byMethod = await pool.query(
    `SELECT method, COUNT(*)::int AS payments, SUM(amount) AS amount, SUM(tip_amount) AS tips
       FROM payments WHERE shift_id = $1 GROUP BY method ORDER BY method`,
    [shift.id]
  );
  const refunds = await pool.query(
    `SELECT refund_method, COUNT(*)::int AS refunds, SUM(amount) AS amount
       FROM refunds WHERE shift_id = $1 AND status = 'approved' GROUP BY refund_method`,
    [shift.id]
  );
  res.json({
    shift,
    cash: shift.status === "open" ? await computeCash(pool, shift.id) : undefined,
    sales_by_method: byMethod.rows,
    refunds: refunds.rows,
  });
}

// ── GET /api/shifts/:id/orders ───────────────────────────────────────────────
async function shiftOrders(req, res) {
  const shift = await findShift(pool, req.restaurant_id, req.params.id);
  if (shift.staff_id !== req.user.sub && !MANAGER_ROLES.includes(req.user.role)) {
    throw forbidden("not your shift");
  }
  const { rows } = await pool.query(
    `SELECT o.id, o.order_number, o.status, o.payment_status, o.grand_total,
            COALESCE(json_agg(json_build_object('id', p.id, 'method', p.method, 'amount', p.amount, 'tip_amount', p.tip_amount)
                     ORDER BY p.created_at) FILTER (WHERE p.id IS NOT NULL), '[]') AS payments
       FROM orders o
       LEFT JOIN payments p ON p.order_id = o.id AND p.shift_id = $1
      WHERE o.restaurant_id = $2 AND (o.shift_id = $1 OR p.id IS NOT NULL)
      GROUP BY o.id ORDER BY o.created_at DESC`,
    [shift.id, req.restaurant_id]
  );
  res.json({ shift_id: shift.id, orders: rows });
}

// ── GET /api/shifts/report/differences?period=today|week|month ───────────────
async function differenceReport(req, res) {
  const period = { today: "day", week: "week", month: "month" }[req.query.period] || null;
  const { rows } = await pool.query(
    `SELECT ${SHIFT_COLUMNS},
            (abs(s.difference) > r.cash_difference_tolerance) AS exceeds_tolerance
       FROM shifts s
       JOIN staff st ON st.id = s.staff_id
       JOIN restaurants r ON r.id = s.restaurant_id
      WHERE s.restaurant_id = $1 AND s.status IN ('closed', 'approved')
        AND ($2::text IS NULL OR s.opened_at >= (date_trunc($2, now() AT TIME ZONE r.timezone) AT TIME ZONE r.timezone))
      ORDER BY s.opened_at DESC`,
    [req.restaurant_id, period]
  );
  res.json({ period: req.query.period || "all", report: rows });
}

module.exports = { currentShift, openShift, closeShift, approveShift, listShifts, getShift, shiftOrders, differenceReport };

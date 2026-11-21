"use strict";

const { pool } = require("../db/pool");

/**
 * GET /api/shifts/current - Get current open shift for restaurant
 */
async function currentShift(req, res) {
  const result = await pool.query(
    `SELECT s.id, s.staff_id, s.opened_at, s.closed_at, 
       s.opening_cash, s.expected_cash, s.counted_cash, s.difference,
       s.status, st.name AS staff_name, st.role AS staff_role
       FROM shifts s
       LEFT JOIN staff st ON s.staff_id = st.id
       WHERE s.restaurant_id = (SELECT restaurant_id FROM staff WHERE id = (SELECT staff_id FROM shifts WHERE status = 'open' LIMIT 1))
       AND s.status = 'open'
       ORDER BY s.opened_at DESC
       LIMIT 1`
  );
  res.json({ shift: result.rows[0] || null });
}

/**
 * POST /api/shifts/open - Open a new shift with opening cash
 */
async function openShift(req, res) {
  const { opening_cash, staff_id } = req.body;

  if (!opening_cash || opening_cash < 0) {
    return res.status(400).json({
      error: { code: "validation_error", message: "opening_cash must be a non-negative number" },
    });
  }

  // Use staff from token if not provided
  const staffId = staff_id || req.user?.sub;

  const result = await pool.query(
    `INSERT INTO shifts (restaurant_id, staff_id, opened_at, opening_cash, status)
     VALUES ((SELECT restaurant_id FROM staff WHERE id = $1), $2, now(), $3, 'open')
     RETURNING id, staff_id, opened_at, opening_cash, status`,
    [staffId, opening_cash]
  );

  res.status(201).json({ shift: result.rows[0] });
}

/**
 * POST /api/shifts/:id/close - Close shift: count cash, compute difference
 */
async function closeShift(req, res) {
  const { id } = req.params;
  const { counted_cash } = req.body;

  if (counted_cash === undefined || counted_cash < 0) {
    return res.status(400).json({
      error: { code: "validation_error", message: "counted_cash must be a non-negative number" },
    });
  }

  const result = await pool.query(
    `UPDATE shifts 
     SET counted_cash = $1, closed_at = now(), difference = $2::numeric - counted_cash, status = 'closed'
     WHERE id = $3
     RETURNING id, staff_id, opened_at, closing_at, opening_cash, counted_cash, difference, status`,
    [Number(counted_cash), `expected_cash - counted_cash::numeric`, id]
  );

  if (result.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "shift not found" } });
  }

  res.json({ shift: result.rows[0] });
}

/**
 * GET /api/shifts - List all shifts with optional date filter
 */
async function listShifts(req, res) {
  const { from, to, staff_id } = req.query;
  let query = `SELECT s.id, s.staff_id, st.name AS staff_name, st.role AS staff_role,
       s.opened_at, s.closed_at, s.opening_cash, s.counted_cash, s.difference, s.status
       FROM shifts s
       LEFT JOIN staff st ON s.staff_id = st.id
       WHERE s.restaurant_id = (SELECT restaurant_id FROM staff WHERE id = (SELECT staff_id FROM shifts WHERE status = 'open' LIMIT 1))`;
  const params = [];
  let paramCount = 0;

  if (from) {
    paramCount++;
    query += ` AND s.opened_at >= to_timestamp($${paramCount})`;
    params.push(from);
  }
  if (to) {
    paramCount++;
    query += ` AND s.opened_at <= to_timestamp($${paramCount})`;
    params.push(to);
  }
  if (staff_id) {
    paramCount++;
    query += ` AND s.staff_id = $${paramCount}`;
    params.push(staff_id);
  }
  query += ` ORDER BY s.opened_at DESC`;

  const result = await pool.query(query, params);
  res.json({ shifts: result.rows });
}

/**
 * GET /api/shifts/:id/orders - Orders and payments calculated for this shift
 */
async function shiftOrders(req, res) {
  const { id } = req.params;
  const result = await pool.query(
    `SELECT o.id, o.table_id, o.status, o.payment_status, o.grand_total,
       p.amount AS payment_amount, p.payment_method
       FROM orders o
       LEFT JOIN payments p ON p.order_id = o.id AND p.status = 'partial' OR p.status = 'paid'
       WHERE o.shift_id = $1
       ORDER BY o.created_at DESC`,
    [id]
  );
  res.json({ orders: result.rows });
}

/**
 * GET /api/shifts/report/differences - Difference report
 */
async function differenceReport(req, res) {
  const { period } = req.query; // today | week | month
  const now = new Date();
  let startDate;
  
  if (period === 'today') {
    startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  } else if (period === 'week') {
    const day = now.getDay() || 7; // 0=Sunday, make it 1=Monday
    const diff = now.getDate() - day;
    startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - diff);
  } else if (period === 'month') {
    startDate = new Date(now.getFullYear(), now.getMonth(), 1);
  } else {
    startDate = new Date(0); // all time
  }

  const result = await pool.query(
    `SELECT s.id, s.opened_at, s.closed_at, 
       s.opening_cash, s.counted_cash, 
       (s.counted_cash - s.opening_cash)::numeric AS difference,
       s.status
       FROM shifts s
       WHERE s.restaurant_id = (SELECT restaurant_id FROM staff WHERE id = (SELECT staff_id FROM shifts WHERE status = 'open' LIMIT 1))
       AND s.opened_at >= $1
       ORDER BY s.opened_at DESC`,
    [startDate]
  );
  res.json({ report: result.rows });
}

module.exports = { currentShift, openShift, closeShift, listShifts, shiftOrders, differenceReport };
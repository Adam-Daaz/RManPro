"use strict";

const { pool } = require("../db/pool");

/**
 * GET /api/shifts/current - Get current open shift for restaurant
 */
async function currentShift(req, res) {
  const restaurantId = req.restaurant_id;

  const result = await pool.query(
    `SELECT s.id, s.staff_id, s.opened_at, s.closed_at,
       s.opening_cash, s.expected_cash, s.counted_cash, s.difference,
       s.status, st.name AS staff_name, st.role AS staff_role
       FROM shifts s
       LEFT JOIN staff st ON s.staff_id = st.id
      WHERE s.restaurant_id = $1 AND s.status = 'open'
      ORDER BY s.opened_at DESC
      LIMIT 1`,
    [restaurantId]
  );
  res.json({ shift: result.rows[0] || null });
}

/**
 * POST /api/shifts/open - Open a new shift with opening cash
 */
async function openShift(req, res) {
  const { opening_cash, staff_id } = req.body;

  if (opening_cash === undefined || opening_cash === null || Number(opening_cash) < 0) {
    return res.status(400).json({
      error: { code: "validation_error", message: "opening_cash must be a non-negative number" },
    });
  }

  const staffId = staff_id || req.user?.sub;
  if (!staffId) {
    return res.status(400).json({
      error: { code: "validation_error", message: "staff_id is required" },
    });
  }

  // A cashier opens their own drawer, not a colleague's.
  if (!["admin", "manager"].includes(req.user.role) && staffId !== req.user.sub) {
    return res.status(403).json({
      error: { code: "forbidden", message: "you can only open your own shift" },
    });
  }

  try {
    const staffCheck = await pool.query(
      "SELECT id FROM staff WHERE id = $1 AND restaurant_id = $2 AND is_active = TRUE",
      [staffId, req.restaurant_id]
    );
    if (staffCheck.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "staff not found" } });
    }

    const existing = await pool.query(
      "SELECT id FROM shifts WHERE staff_id = $1 AND status = 'open' LIMIT 1",
      [staffId]
    );
    if (existing.rows.length > 0) {
      return res.status(409).json({
        error: { code: "conflict", message: "staff already has an open shift" },
      });
    }

    const result = await pool.query(
      `INSERT INTO shifts (restaurant_id, staff_id, opened_at, opening_cash, status)
       VALUES ($3, $1, now(), $2, 'open')
       RETURNING id, staff_id, opened_at, opening_cash, status`,
      [staffId, Number(opening_cash), req.restaurant_id]
    );

    res.status(201).json({ shift: result.rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({
        error: { code: "conflict", message: "staff already has an open shift" },
      });
    }
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

/**
 * POST /api/shifts/:id/close - Close shift: count cash, compute difference
 */
async function closeShift(req, res) {
  const { id } = req.params;
  const { counted_cash } = req.body;

  if (counted_cash === undefined || counted_cash === null || Number(counted_cash) < 0) {
    return res.status(400).json({
      error: { code: "validation_error", message: "counted_cash must be a non-negative number" },
    });
  }

  const shiftResult = await pool.query(
    "SELECT id, staff_id, status FROM shifts WHERE id = $1 AND restaurant_id = $2",
    [id, req.restaurant_id]
  );
  if (shiftResult.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "shift not found" } });
  }

  const shift = shiftResult.rows[0];
  if (shift.status !== "open") {
    return res.status(409).json({ error: { code: "conflict", message: "shift is already closed" } });
  }
  if (!["admin", "manager"].includes(req.user.role) && shift.staff_id !== req.user.sub) {
    return res.status(403).json({
      error: { code: "forbidden", message: "you can only close your own shift" },
    });
  }

  const result = await pool.query(
    `UPDATE shifts
        SET counted_cash = $1,
            closed_at = now(),
            status = 'closed',
            expected_cash = opening_cash
              + COALESCE((SELECT SUM(amount) FROM payments
                           WHERE shift_id = shifts.id AND method = 'cash'), 0)
              - COALESCE((SELECT SUM(amount) FROM refunds
                           WHERE shift_id = shifts.id
                             AND refund_method = 'cash'
                             AND status = 'approved'), 0)
      WHERE id = $2 AND restaurant_id = $3 AND status = 'open'
      RETURNING id, staff_id, opened_at, closed_at, opening_cash, expected_cash, counted_cash, difference, status`,
    [Number(counted_cash), id, req.restaurant_id]
  );

  if (result.rows.length === 0) {
    return res.status(409).json({ error: { code: "conflict", message: "shift is already closed" } });
  }

  // Z report: the ESC/POS renderer already understands `shift_report`, it just
  // had no producer. Printing is secondary — a printer problem must never
  // leave a drawer open in the books.
  const closed = result.rows[0];
  try {
    await pool.query(
      `INSERT INTO print_jobs (restaurant_id, type, station, payload, status)
       VALUES ($1, 'shift_report', 'cashier', $2::jsonb, 'queued')`,
      [
        req.restaurant_id,
        JSON.stringify({
          shift_id: closed.id,
          staff_id: closed.staff_id,
          opened_at: closed.opened_at,
          closed_at: closed.closed_at,
          opening_cash: closed.opening_cash,
          expected_cash: closed.expected_cash,
          counted_cash: closed.counted_cash,
          difference: closed.difference,
        }),
      ]
    );
  } catch (err) {
    if (req.log && typeof req.log.warn === "function") {
      req.log.warn({ err: err.message }, "could not enqueue shift report");
    }
  }

  res.json({ shift: closed });
}

/**
 * GET /api/shifts - List all shifts with optional date filter
 */
async function listShifts(req, res) {
  const restaurantId = req.restaurant_id;
  const { from, to, staff_id } = req.query;

  const params = [restaurantId];
  let paramCount = 1;
  let query = `SELECT s.id, s.staff_id, st.name AS staff_name, st.role AS staff_role,
       s.opened_at, s.closed_at, s.opening_cash, s.counted_cash, s.difference, s.status
       FROM shifts s
       LEFT JOIN staff st ON s.staff_id = st.id
      WHERE s.restaurant_id = $1`;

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
       p.amount AS payment_amount, p.method AS payment_method
       FROM orders o
       LEFT JOIN payments p ON p.order_id = o.id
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
  const restaurantId = req.restaurant_id;
  const { period } = req.query;
  const now = new Date();
  let startDate;

  if (period === "today") {
    startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  } else if (period === "week") {
    const day = now.getDay() || 7;
    const diff = now.getDate() - day;
    startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - diff);
  } else if (period === "month") {
    startDate = new Date(now.getFullYear(), now.getMonth(), 1);
  } else {
    startDate = new Date(0);
  }

  const result = await pool.query(
    `SELECT s.id, s.opened_at, s.closed_at,
       s.opening_cash, s.counted_cash,
       s.difference,
       s.status
       FROM shifts s
      WHERE s.restaurant_id = $1
        AND s.opened_at >= $2
      ORDER BY s.opened_at DESC`,
    [restaurantId, startDate]
  );
  res.json({ report: result.rows });
}

module.exports = { currentShift, openShift, closeShift, listShifts, shiftOrders, differenceReport };
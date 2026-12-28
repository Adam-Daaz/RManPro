"use strict";

const { handleError } = require("../lib/http-error");

const { pool } = require("../db/pool");
const { recordAudit } = require("../lib/audit");
const { notifyShiftClosed } = require("../services/ops-mail");
const { KINDS, ensureRun, closingGate } = require("./checklists");

// A cashier may hand out this much from the drawer before a manager signs it off.
// Anything unreadable falls back instead of silently disabling the cap.
const DEFAULT_PAYOUT_LIMIT = 200;
function payoutLimit() {
  const n = Number(process.env.CASH_PAYOUT_CASHIER_LIMIT);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_PAYOUT_LIMIT;
}

/**
 * What should be in the drawer right now?
 * opening + cash sales - cash refunds - paid outs - cash drops.
 * This is the same formula the close and the Z report use, in one place.
 */
async function drawerState(shiftId, restaurantId, db = pool) {
  const result = await db.query(
    `SELECT s.id, s.opening_cash,
       COALESCE((SELECT SUM(p.amount) FROM payments p
                  WHERE p.shift_id = s.id AND p.method = 'cash'), 0) AS cash_sales,
       COALESCE((SELECT SUM(r.amount) FROM refunds r
                  WHERE r.shift_id = s.id AND r.refund_method = 'cash'
                    AND r.status = 'approved'), 0) AS cash_refunds,
       COALESCE((SELECT SUM(m.amount) FROM cash_movements m
                  WHERE m.shift_id = s.id AND m.kind = 'paid_out'), 0) AS paid_out,
       COALESCE((SELECT SUM(m.amount) FROM cash_movements m
                  WHERE m.shift_id = s.id AND m.kind = 'cash_drop'), 0) AS cash_drops
     FROM shifts s WHERE s.id = $1 AND s.restaurant_id = $2`,
    [shiftId, restaurantId]
  );
  const row = result.rows[0];
  if (!row) return null;

  const drawer = {
    opening_cash: Number(row.opening_cash),
    cash_sales: Number(row.cash_sales),
    cash_refunds: Number(row.cash_refunds),
    paid_out: Number(row.paid_out),
    cash_drops: Number(row.cash_drops),
  };
  drawer.expected_cash =
    drawer.opening_cash + drawer.cash_sales - drawer.cash_refunds - drawer.paid_out - drawer.cash_drops;
  return drawer;
}

async function blindCountEnabled(restaurantId, db = pool) {
  const result = await db.query("SELECT settings FROM restaurants WHERE id = $1", [restaurantId]);
  const settings = result.rows[0] ? result.rows[0].settings || {} : {};
  return settings.blind_count === true;
}

// A cashier on a blind count must not receive the expected cash from any
// endpoint before the shift is closed. Managers and admins always see it.
async function hideExpectedFor(req) {
  if (["admin", "manager"].includes(req.user && req.user.role)) return false;
  return blindCountEnabled(req.restaurant_id);
}

// On a blind count the cashier must not be able to derive the expected cash
// from the drawer lines: hide every sales/refund/drop component. Opening cash
// and paid-outs stay because the cashier entered them.
function withoutExpected(drawer) {
  if (!drawer) return drawer;
  const copy = { ...drawer };
  delete copy.expected_cash;
  delete copy.cash_sales;
  delete copy.cash_refunds;
  delete copy.cash_drops;
  return copy;
}

/**
 * GET /api/shifts/:id/summary - the same figures the close uses, for the
 * printed shift summary. A cashier on a blind count gets no expected cash;
 * a manager or admin always sees it.
 */
async function shiftSummary(req, res) {
  const { id } = req.params;
  try {
    const shiftResult = await pool.query(
      `SELECT s.id, s.staff_id, s.opened_at, s.closed_at, s.opening_cash, s.expected_cash,
              s.counted_cash, s.difference, s.difference_note, s.status,
              st.name AS staff_name
         FROM shifts s
         LEFT JOIN staff st ON st.id = s.staff_id AND st.restaurant_id = s.restaurant_id
        WHERE s.id = $1 AND s.restaurant_id = $2`,
      [id, req.restaurant_id]
    );
    if (shiftResult.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "shift not found" } });
    }
    const shift = shiftResult.rows[0];
    const privileged = ["admin", "manager"].includes(req.user.role);
    if (!privileged && shift.staff_id !== req.user.sub) {
      return res.status(403).json({
        error: { code: "forbidden", message: "you can only view your own shift" },
      });
    }

    const drawer = await drawerState(id, req.restaurant_id);
    const methods = await pool.query(
      `SELECT p.method, COALESCE(SUM(p.amount), 0) AS amount
         FROM payments p
        WHERE p.shift_id = $1 AND p.restaurant_id = $2
        GROUP BY p.method
        ORDER BY p.method`,
      [id, req.restaurant_id]
    );
    const refunds = await pool.query(
      `SELECT COALESCE(SUM(r.amount), 0) AS total
         FROM refunds r
        WHERE r.shift_id = $1 AND r.restaurant_id = $2 AND r.status = 'approved'`,
      [id, req.restaurant_id]
    );

    const blind = !privileged && (await blindCountEnabled(req.restaurant_id));
    const safeDrawer = blind ? withoutExpected(drawer) : { ...drawer };
    const safeShift = { ...shift };
    if (blind) {
      safeShift.expected_cash = null;
      safeShift.difference = null;
      if (shift.status === "open") safeShift.counted_cash = null;
    }
    const byMethod = methods.rows
      .map((row) => ({ method: row.method, amount: Number(row.amount) }))
      .filter((row) => !(blind && row.method === "cash"));

    res.json({
      shift: safeShift,
      drawer: safeDrawer,
      by_method: byMethod,
      refunds_total: Number(refunds.rows[0].total),
      blind,
    });
  } catch (err) {
    handleError(res, err, req);
  }
}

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
  const shift = result.rows[0] || null;
  const hideExpected = shift ? await hideExpectedFor(req) : false;
  const drawer = shift ? await drawerState(shift.id, restaurantId) : null;
  const safeShift = shift ? { ...shift } : null;
  if (hideExpected && safeShift) safeShift.expected_cash = null;
  res.json({
    shift: safeShift,
    drawer: hideExpected ? withoutExpected(drawer) : drawer,
    cash_movements: shift ? await listMovementsFor(shift.id, restaurantId) : [],
  });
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
      "SELECT id FROM shifts WHERE staff_id = $1 AND status = 'open' AND restaurant_id = $2 LIMIT 1",
      [staffId, req.restaurant_id]
    );
    if (existing.rows.length > 0) {
      return res.status(409).json({
        error: { code: "conflict", message: "staff already has an open shift" },
      });
    }

    const client = await pool.connect();
    let result;
    try {
      await client.query("BEGIN");
      result = await client.query(
        `INSERT INTO shifts (restaurant_id, staff_id, opened_at, opening_cash, status)
         VALUES ($3, $1, now(), $2, 'open')
         RETURNING id, staff_id, opened_at, opening_cash, status`,
        [staffId, Number(opening_cash), req.restaurant_id]
      );
      await recordAudit(client, {
        restaurant_id: req.restaurant_id,
        user: req.user,
        action: "shift.opened",
        entity_type: "shift",
        entity_id: result.rows[0].id,
        details: { staff_id: staffId, opening_cash: Number(opening_cash) },
      });
      // The opening and closing lists start with the shift, with a copy of the
      // template as it is today. A shift with no configured list gets none.
      for (const kind of KINDS) {
        await ensureRun(client, req.restaurant_id, result.rows[0].id, kind, req.user.sub);
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    res.status(201).json({ shift: result.rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({
        error: { code: "conflict", message: "staff already has an open shift" },
      });
    }
    handleError(res, err, req);
  }
}

/**
 * POST /api/shifts/:id/close - Close shift: count cash, compute difference
 */
async function closeShift(req, res) {
  const { id } = req.params;
  const { counted_cash, difference_note } = req.body;
  const note = difference_note ? String(difference_note).trim().slice(0, 500) : "";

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
  const privileged = ["admin", "manager"].includes(req.user.role);
  if (!privileged && shift.staff_id !== req.user.sub) {
    return res.status(403).json({
      error: { code: "forbidden", message: "you can only close your own shift" },
    });
  }

  // On a blind count the cashier cannot see the difference, so a missing note
  // must not trap the close. The manager still sees the difference and note.
  const blindClose = !privileged && (await blindCountEnabled(req.restaurant_id));

  // The closing list is a condition of the close, checked here and not in the
  // page: whatever the screen showed, an unchecked mandatory line stops it.
  const gate = await closingGate(pool, req.restaurant_id, id);
  if (!gate.ok) {
    return res.status(409).json({
      error: {
        code: "checklist_incomplete",
        message: "complete the closing checklist first",
        missing_items: gate.missing,
      },
    });
  }

  const client = await pool.connect();
  let result;
  try {
    await client.query("BEGIN");
    result = await client.query(
      `UPDATE shifts
          SET counted_cash = $1,
              difference_note = $4,
              closed_at = now(),
              status = 'closed',
              expected_cash = opening_cash
                + COALESCE((SELECT SUM(amount) FROM payments
                             WHERE shift_id = shifts.id AND method = 'cash'), 0)
                - COALESCE((SELECT SUM(amount) FROM refunds
                             WHERE shift_id = shifts.id
                               AND refund_method = 'cash'
                               AND status = 'approved'), 0)
                - COALESCE((SELECT SUM(amount) FROM cash_movements
                             WHERE shift_id = shifts.id), 0)
        WHERE id = $2 AND restaurant_id = $3 AND status = 'open'
        RETURNING id, staff_id, opened_at, closed_at, opening_cash, expected_cash, counted_cash, difference, difference_note, status`,
      [Number(counted_cash), id, req.restaurant_id, note || null]
    );
    if (result.rows.length > 0) {
      // A difference with no reason cannot be reviewed later. The window is
      // still open at this point, so the close is refused cleanly.
      if (Number(result.rows[0].difference) !== 0 && !note && !blindClose) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: {
            code: "difference_note_required",
            message: "a cash difference needs a note",
          },
        });
      }
      const drawer = await drawerState(result.rows[0].id, req.restaurant_id, client);
      await recordAudit(client, {
        restaurant_id: req.restaurant_id,
        user: req.user,
        action: "shift.closed",
        entity_type: "shift",
        entity_id: result.rows[0].id,
        details: {
          opening_cash: Number(result.rows[0].opening_cash),
          difference_note: note || null,
          blind: blindClose,
          note_missing: Number(result.rows[0].difference) !== 0 && !note,
          cash_sales: drawer ? drawer.cash_sales : 0,
          cash_refunds: drawer ? drawer.cash_refunds : 0,
          paid_out: drawer ? drawer.paid_out : 0,
          cash_drops: drawer ? drawer.cash_drops : 0,
          expected_cash: Number(result.rows[0].expected_cash),
          counted_cash: Number(result.rows[0].counted_cash),
          difference: Number(result.rows[0].difference),
        },
      });
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    handleError(res, err, req);
    return;
  } finally {
    client.release();
  }

  if (result.rows.length === 0) {
    return res.status(409).json({ error: { code: "conflict", message: "shift is already closed" } });
  }

  // Z report: the ESC/POS renderer already understands `shift_report`, it just
  // had no producer. Printing is secondary — a printer problem must never
  // leave a drawer open in the books.
  const closed = result.rows[0];
  try {
    const drawer = await drawerState(closed.id, req.restaurant_id);
    const staff = await pool.query("SELECT name FROM staff WHERE id = $1 AND restaurant_id = $2", [closed.staff_id, req.restaurant_id]);
    // A blind close prints at the cashier station: the job carries no expected
    // cash, difference or drawer components. The manager sees them on screen.
    const printPayload = blindClose
      ? {
          shift_id: closed.id,
          staff_id: closed.staff_id,
          staff_name: staff.rows[0] ? staff.rows[0].name : null,
          opened_at: closed.opened_at,
          closed_at: closed.closed_at,
          opening_cash: closed.opening_cash,
          paid_out: drawer ? drawer.paid_out : 0,
          blind: true,
        }
      : {
          shift_id: closed.id,
          staff_id: closed.staff_id,
          staff_name: staff.rows[0] ? staff.rows[0].name : null,
          opened_at: closed.opened_at,
          closed_at: closed.closed_at,
          opening_cash: closed.opening_cash,
          cash_sales: drawer ? drawer.cash_sales : 0,
          cash_refunds: drawer ? drawer.cash_refunds : 0,
          paid_out: drawer ? drawer.paid_out : 0,
          cash_drops: drawer ? drawer.cash_drops : 0,
          expected_cash: closed.expected_cash,
          counted_cash: closed.counted_cash,
          difference: closed.difference,
        };
    await pool.query(
      `INSERT INTO print_jobs (restaurant_id, type, station, payload, status)
       VALUES ($1, 'shift_report', 'cashier', $2::jsonb, 'queued')`,
      [req.restaurant_id, JSON.stringify(printPayload)]
    );
  } catch (err) {
    if (req.log && typeof req.log.warn === "function") {
      req.log.warn({ err: err.message }, "could not enqueue shift report");
    }
  }

  // Owner summary of the close. Best-effort: the close is already committed.
  notifyShiftClosed(req.restaurant_id, closed).catch((err) => {
    if (req.log && typeof req.log.warn === "function") {
      req.log.warn({ err: err.message }, "could not email the shift close");
    }
  });

  // Blind count: the cashier gets the closed shift without the expected cash
  // and difference. The manager sees them on the shift page and in the audit.
  const responseShift = { ...closed };
  if (blindClose) {
    responseShift.expected_cash = null;
    responseShift.difference = null;
  }
  res.json({ shift: responseShift });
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
       s.opened_at, s.closed_at, s.opening_cash, s.counted_cash, s.difference,
       s.difference_note, s.status,
       (s.status = 'closed' AND COALESCE(s.difference, 0) <> 0
         AND (s.difference_note IS NULL OR TRIM(s.difference_note) = '')) AS needs_review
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
  const hideExpected = await hideExpectedFor(req);
  const shifts = hideExpected
    ? result.rows.map((row) => ({
        ...row,
        difference: null,
        difference_note: null,
        needs_review: false,
      }))
    : result.rows;
  res.json({ shifts });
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
      WHERE o.shift_id = $1 AND o.restaurant_id = $2
      ORDER BY o.created_at DESC`,
    [id, req.restaurant_id]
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
       s.difference, s.difference_note,
       s.status
       FROM shifts s
      WHERE s.restaurant_id = $1
        AND s.opened_at >= $2
      ORDER BY s.opened_at DESC`,
    [restaurantId, startDate]
  );
  res.json({ report: result.rows });
}

async function listMovementsFor(shiftId, restaurantId, db = pool) {
  const result = await db.query(
    `SELECT m.id, m.shift_id, m.kind, m.amount, m.reason_code, m.notes,
            m.created_by, creator.name AS created_by_name,
            m.approved_by, approver.name AS approved_by_name, m.created_at
       FROM cash_movements m
       LEFT JOIN staff creator ON creator.id = m.created_by
       LEFT JOIN staff approver ON approver.id = m.approved_by
      WHERE m.shift_id = $1 AND m.restaurant_id = $2
      ORDER BY m.created_at ASC`,
    [shiftId, restaurantId]
  );
  return result.rows;
}

/**
 * POST /api/shifts/:id/cash-movements
 * Money leaves the drawer outside sales: an expense paid from the till, or a
 * drop to the safe. Until this existed, expected_cash could never match the
 * counted cash and every such shift looked like theft or a mistake.
 */
async function createCashMovement(req, res) {
  const { id } = req.params;
  const { kind, amount, reason_code, notes } = req.body;
  const value = Number(amount);
  const isManager = ["admin", "manager"].includes(req.user.role);
  const hideExpected = await hideExpectedFor(req);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const shiftResult = await client.query(
      `SELECT id, staff_id, status
         FROM shifts
        WHERE id = $1 AND restaurant_id = $2
        FOR UPDATE`,
      [id, req.restaurant_id]
    );
    if (shiftResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "shift not found" } });
    }

    const shift = shiftResult.rows[0];
    if (shift.status !== "open") {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: { code: "conflict", message: "shift is already closed" } });
    }
    if (!isManager && shift.staff_id !== req.user.sub) {
      await client.query("ROLLBACK");
      return res.status(403).json({
        error: { code: "forbidden", message: "you can only move cash on your own shift" },
      });
    }

    const drawer = await drawerState(id, req.restaurant_id, client);
    const limit = payoutLimit();
    let approvedBy = null;

    if (kind === "paid_out" && !isManager && value > limit) {
      await client.query("ROLLBACK");
      return res.status(403).json({
        error: {
          code: "payout_requires_approval",
          message: `paid outs above ${limit} need a manager`,
        },
      });
    }
    if (kind === "paid_out" && isManager && value > limit) {
      approvedBy = req.user.sub;
    }

    // You cannot take more out than is physically there, whatever the receipt says.
    if (value > drawer.expected_cash) {
      await client.query("ROLLBACK");
      if (hideExpected) {
        return res.status(400).json({
          error: {
            code: "insufficient_drawer",
            message: "the drawer does not hold this amount",
          },
        });
      }
      return res.status(400).json({
        error: {
          code: "insufficient_drawer",
          message: `the drawer holds ${drawer.expected_cash.toFixed(2)}`,
          available_drawer: drawer.expected_cash,
        },
      });
    }

    const inserted = await client.query(
      `INSERT INTO cash_movements
         (restaurant_id, shift_id, kind, amount, reason_code, notes, created_by, approved_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, shift_id, kind, amount, reason_code, notes,
                 created_by, approved_by, created_at`,
      [req.restaurant_id, id, kind, value, reason_code, notes || null, req.user.sub, approvedBy]
    );

    await recordAudit(client, {
      restaurant_id: req.restaurant_id,
      user: req.user,
      action: "cash_movement.created",
      entity_type: "cash_movement",
      entity_id: inserted.rows[0].id,
      details: {
        shift_id: id,
        kind,
        amount: value,
        reason_code,
        notes: notes || null,
        approved_by: approvedBy,
        drawer_expected_after: Number(drawer.expected_cash) - value,
      },
    });

    await client.query("COMMIT");
    const latestDrawer = await drawerState(id, req.restaurant_id);
    res.status(201).json({
      movement: inserted.rows[0],
      drawer: hideExpected ? withoutExpected(latestDrawer) : latestDrawer,
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    if (err.code === "23514") {
      return res.status(400).json({
        error: { code: "validation_error", message: "reason_code is not valid for this movement" },
      });
    }
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

/**
 * GET /api/shifts/:id/cash-movements
 */
async function listCashMovements(req, res) {
  const { id } = req.params;
  const shift = await pool.query(
    "SELECT id FROM shifts WHERE id = $1 AND restaurant_id = $2",
    [id, req.restaurant_id]
  );
  if (shift.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "shift not found" } });
  }
  const hideExpected = await hideExpectedFor(req);
  const drawer = await drawerState(id, req.restaurant_id);
  res.json({
    movements: await listMovementsFor(id, req.restaurant_id),
    drawer: hideExpected ? withoutExpected(drawer) : drawer,
  });
}

module.exports = {
  currentShift,
  openShift,
  closeShift,
  shiftSummary,
  listShifts,
  shiftOrders,
  differenceReport,
  createCashMovement,
  listCashMovements,
};
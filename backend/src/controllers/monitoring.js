"use strict";

const { handleError } = require("../lib/http-error");

const { pool } = require("../db/pool");
const errorTracker = require("../lib/error-tracker");
const { getPrintHealth } = require("../lib/print-health");

const RESTAURANT_DEFAULT_TOLERANCE = 5;

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

async function printHealth(restaurantId) {
  return getPrintHealth(restaurantId);
}

async function shiftVariances(restaurantId) {
  // Tolerance comes from the restaurant row; fall back to a small default so a
  // missing column never hides a real variance.
  const r = await pool.query(
    "SELECT cash_difference_tolerance FROM restaurants WHERE id = $1",
    [restaurantId]
  );
  const tolerance = num(r.rows[0] && r.rows[0].cash_difference_tolerance, RESTAURANT_DEFAULT_TOLERANCE);

  const result = await pool.query(
    `SELECT s.id, s.staff_id, st.name AS staff_name, s.difference, s.closed_at, s.status
       FROM shifts s
       LEFT JOIN staff st ON st.id = s.staff_id
      WHERE s.restaurant_id = $1
        AND s.status IN ('closed', 'approved')
        AND s.closed_at IS NOT NULL
        AND ABS(COALESCE(s.difference, 0)) > $2
      ORDER BY s.closed_at DESC
      LIMIT 25`,
    [restaurantId, tolerance]
  );

  return {
    tolerance,
    shifts: result.rows.map((row) => ({
      shift_id: row.id,
      staff_id: row.staff_id,
      staff_name: row.staff_name,
      difference: Number(row.difference || 0),
      status: row.status,
      closed_at: row.closed_at,
    })),
  };
}

async function lockoutSummary(restaurantId) {
  const locked = await pool.query(
    `SELECT COUNT(*)::int AS c
       FROM staff
      WHERE restaurant_id = $1
        AND locked_until IS NOT NULL
        AND locked_until > now()`,
    [restaurantId]
  );

  // Recent failed logins across the whole host are not scoped per restaurant in
  // the table; count attempts for phones that belong to this restaurant instead.
  const recent = await pool.query(
    `SELECT COUNT(*)::int AS c
              FROM login_attempts la
      WHERE la.restaurant_id = $1
         AND la.successful = FALSE
         AND la.created_at > now() - interval '15 minutes'`,
    [restaurantId]
  );

  return {
    currently_locked: Number((locked.rows[0] && locked.rows[0].c) || 0),
    recent_failed_logins: Number((recent.rows[0] && recent.rows[0].c) || 0),
  };
}

async function overview(req, res) {
  try {
    const restaurantId = req.restaurant_id;

    const [print, variances, lockouts] = await Promise.all([
      printHealth(restaurantId),
      shiftVariances(restaurantId),
      lockoutSummary(restaurantId),
    ]);

    const errors = {
      total: errorTracker.count(restaurantId),
      recent: errorTracker.recent(10, restaurantId),
    };

    const alerts = [];
    if (print.failed > 0) {
      alerts.push({
        kind: "print_jobs_failed",
        severity: "warning",
        count: print.failed,
        message: `${print.failed} مهمة طباعة فاشلة`,
      });
    }
    if (print.queued > 0 && print.oldest_queued_age_s > 120) {
      alerts.push({
        kind: "print_queue_stale",
        severity: "warning",
        count: print.queued,
        message: `طابور طباعة متوقف منذ ${print.oldest_queued_age_s} ثانية`,
      });
    }
    if (variances.shifts.length > 0) {
      alerts.push({
        kind: "shift_variance",
        severity: "warning",
        count: variances.shifts.length,
        message: `${variances.shifts.length} وردية بفرق يتجاوز الحد`,
      });
    }
    if (lockouts.currently_locked > 0 || lockouts.recent_failed_logins >= 10) {
      alerts.push({
        kind: "login_lockout_wave",
        severity: "warning",
        count: lockouts.currently_locked || lockouts.recent_failed_logins,
        message: "موجة أقفال دخول",
      });
    }
    if (errors.total > 0) {
      alerts.push({
        kind: "recent_errors",
        severity: "error",
        count: errors.total,
        message: `${errors.total} خطأ حديث`,
      });
    }

    res.json({
      checked_at: new Date().toISOString(),
      needs_attention: alerts.length > 0,
      alerts,
      print,
      shift_variances: variances.shifts,
      shift_variance_tolerance: variances.tolerance,
      lockouts,
      errors,
    });
  } catch (err) {
    // handleError already records and logs; recording here too double-counted
    // every failure of this endpoint.
    handleError(res, err, req);
  }
}

async function listErrors(req, res) {
  res.json({ errors: errorTracker.recent(50, req.restaurant_id) });
}

module.exports = { overview, listErrors, printHealth, shiftVariances, lockoutSummary };
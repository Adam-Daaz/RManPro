"use strict";

const { handleError } = require("../lib/http-error");

const { pool } = require("../db/pool");
const errorTracker = require("../lib/error-tracker");
const errorLog = require("../lib/error-log");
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

/**
 * Invoices the authority refused, and invoices still pending with no retry
 * left. Both need a person; the retry worker cannot clear them alone.
 */
async function invoiceHealth(restaurantId) {
  const result = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'rejected'
         AND updated_at >= now() - interval '7 days')::int AS rejected,
       COUNT(*) FILTER (WHERE status = 'pending' AND attempts >= 5
         AND (next_retry_at IS NULL OR next_retry_at <= now()))::int AS stuck,
       COUNT(*) FILTER (WHERE status = 'pending')::int AS pending
     FROM invoice_submissions
     WHERE restaurant_id = $1`,
    [restaurantId]
  );
  const row = result.rows[0];
  return {
    rejected: row.rejected,
    stuck: row.stuck,
    pending: row.pending,
    needs_attention: row.rejected > 0 || row.stuck > 0,
  };
}

/**
 * Owner mail health: is a channel configured, and did today's summary leave
 * after its hour? A silently missing summary is the failure the owner cannot
 * see anywhere else.
 */
async function mailHealth(restaurantId) {
  const result = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [restaurantId]);
  const settings = (result.rows[0] && result.rows[0].settings) || {};
  const alerts = settings.alerts || {};
  const smtp = settings.smtp || {};
  const configured = Boolean(alerts.email) && Boolean(smtp.host) && alerts.enabled !== false;
  const dailySummary = alerts.daily_summary === true;
  const hour = alerts.summary_hour === undefined ? 22 : Number(alerts.summary_hour);

  let summarySentToday = false;
  if (configured && dailySummary) {
    // Same day string the worker writes (UTC), and the same local hour it
    // compares against.
    const day = new Date().toISOString().slice(0, 10);
    const sent = await pool.query(
      "SELECT 1 FROM ops_mail_log WHERE restaurant_id = $1 AND kind = 'daily_summary' AND day = $2",
      [restaurantId, day]
    );
    summarySentToday = sent.rowCount > 0;
  }
  const summaryPending =
    configured && dailySummary && !summarySentToday && new Date().getHours() >= hour;

  return {
    configured,
    daily_summary: dailySummary,
    shift_summary: alerts.shift_summary !== false,
    summary_hour: hour,
    summary_sent_today: summarySentToday,
    summary_pending: summaryPending,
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

    const [print, variances, lockouts, invoices, mail] = await Promise.all([
      printHealth(restaurantId),
      shiftVariances(restaurantId),
      lockoutSummary(restaurantId),
      invoiceHealth(restaurantId),
      mailHealth(restaurantId),
    ]);

    // Read the stored errors so the count survives a restart. The in-memory
    // ring buffer is the fallback if the table is not reachable.
    let errors;
    try {
      await errorTracker.flush();
      const [total, recent] = await Promise.all([
        errorLog.countUnresolved(restaurantId),
        errorLog.list(restaurantId, { limit: 10 }),
      ]);
      errors = { total, recent };
    } catch (err) {
      errors = {
        total: errorTracker.count(restaurantId),
        recent: errorTracker.recent(10, restaurantId),
      };
    }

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
    if (invoices.rejected > 0) {
      alerts.push({
        kind: "invoice_rejected",
        severity: "error",
        count: invoices.rejected,
        message: `${invoices.rejected} فاتورة رفضتها الهيئة`,
      });
    }
    if (invoices.stuck > 0) {
      alerts.push({
        kind: "invoice_stuck",
        severity: "warning",
        count: invoices.stuck,
        message: `${invoices.stuck} فاتورة بلا إعادة محاولة`,
      });
    }
    if (mail.summary_pending) {
      alerts.push({
        kind: "daily_summary_pending",
        severity: "warning",
        count: 1,
        message: "الملخص اليومي لم يُرسل اليوم بعد ساعته",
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
      invoices,
      mail,
      errors,
    });
  } catch (err) {
    // handleError already records and logs; recording here too double-counted
    // every failure of this endpoint.
    handleError(res, err, req);
  }
}

async function listErrors(req, res) {
  const limit = Math.max(1, Math.min(Number(req.query.limit) || 50, 100));
  const includeResolved = req.query.resolved === "1";
  try {
    await errorTracker.flush();
    const rows = await errorLog.list(req.restaurant_id, { limit, includeResolved });
    res.json({ errors: rows });
  } catch (err) {
    res.json({ errors: errorTracker.recent(limit, req.restaurant_id) });
  }
}

// Mark every open error as handled once someone has read it.
async function resolveErrors(req, res) {
  try {
    // The token payload carries the staff id as `sub`.
    const count = await errorLog.resolveAll(req.restaurant_id, req.user && req.user.sub);
    res.json({ resolved: count });
  } catch (err) {
    handleError(res, err, req);
  }
}

module.exports = {
  overview,
  listErrors,
  resolveErrors,
  printHealth,
  shiftVariances,
  lockoutSummary,
  invoiceHealth,
  mailHealth,
};
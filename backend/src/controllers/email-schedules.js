"use strict";

const { handleError } = require("../lib/http-error");

const { pool } = require("../db/pool");
const { systemPool } = require("../db/system-pool");
const { runWithTenant } = require("../db/tenant-context");
const config = require("../config");
const { sendEmail } = require("../services/email");
const reports = require("./reports");

// The kitchen reports are part of the schedule list too: a manager can get the
// recall or kitchen timer report in the morning without opening the dashboard.
const VALID_REPORTS = [
  "sales",
  "top-items",
  "payment-breakdown",
  "reconciliation",
  "orders",
  "recalls",
  "cancellations",
  "kitchen-performance",
  "sla",
];
const VALID_PERIODS = ["day", "week", "month"];

function nextRunAt(hourUtc, from = new Date()) {
  const d = new Date(from);
  d.setUTCHours(hourUtc, 0, 0, 0);
  if (d.getTime() <= from.getTime()) d.setUTCDate(d.getUTCDate() + 1);
  return d;
}

async function getSmtp(restaurantId) {
  const r = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [restaurantId]);
  return (r.rows[0]?.settings || {}).smtp || {};
}

async function fetchReportData(restaurantId, report, from, to) {
  let columns = [];
  let rows = [];
  if (report === "sales") {
    const result = await pool.query(
      `SELECT created_at::date AS date, COUNT(*)::int AS orders_count, COALESCE(SUM(grand_total),0) AS invoiced
         FROM orders WHERE restaurant_id = $1 AND status <> 'cancelled'
           AND (created_at AT TIME ZONE '${config.reportTimeZone}')::date BETWEEN $2::date AND $3::date
         GROUP BY created_at::date ORDER BY created_at::date`,
      [restaurantId, from, to]
    );
    columns = ["date", "orders_count", "invoiced"];
    rows = result.rows;
  } else if (report === "top-items") {
    const result = await pool.query(
      `SELECT mi.name, SUM(oi.qty)::int AS qty_sold, COALESCE(SUM(oi.line_total),0) AS revenue
         FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN menu_items mi ON mi.id = oi.menu_item_id
        WHERE o.restaurant_id = $1 AND o.status <> 'cancelled'
          AND (o.created_at AT TIME ZONE '${config.reportTimeZone}')::date BETWEEN $2::date AND $3::date
        GROUP BY mi.name ORDER BY qty_sold DESC`,
      [restaurantId, from, to]
    );
    columns = ["name", "qty_sold", "revenue"];
    rows = result.rows;
  } else if (report === "payment-breakdown") {
    const result = await pool.query(
      `SELECT method, COUNT(*)::int AS count, COALESCE(SUM(amount),0) AS total
         FROM payments WHERE restaurant_id = $1 AND (created_at AT TIME ZONE '${config.reportTimeZone}')::date BETWEEN $2::date AND $3::date
         GROUP BY method ORDER BY total DESC`,
      [restaurantId, from, to]
    );
    columns = ["method", "count", "total"];
    rows = result.rows;
  } else if (report === "reconciliation") {
    const result = await pool.query(
      `SELECT created_at::date AS date, COALESCE(SUM(grand_total),0) AS invoiced
         FROM orders WHERE restaurant_id = $1 AND status <> 'cancelled'
           AND (created_at AT TIME ZONE '${config.reportTimeZone}')::date BETWEEN $2::date AND $3::date
         GROUP BY created_at::date ORDER BY created_at::date`,
      [restaurantId, from, to]
    );
    columns = ["date", "invoiced"];
    rows = result.rows;
  } else if (report === "orders") {
    const result = await pool.query(
      `SELECT o.id, o.order_type, o.status, o.payment_status, o.grand_total, o.created_at,
              c.name AS customer_name
         FROM orders o LEFT JOIN customers c ON c.id = o.customer_id
        WHERE o.restaurant_id = $1 AND (o.created_at AT TIME ZONE '${config.reportTimeZone}')::date BETWEEN $2::date AND $3::date
        ORDER BY o.created_at DESC`,
      [restaurantId, from, to]
    );
    columns = ["id", "order_type", "status", "payment_status", "grand_total", "created_at", "customer_name"];
    rows = result.rows;
  } else if (["recalls", "cancellations", "kitchen-performance", "sla"].includes(report)) {
    // One source of truth with the dashboard and the export buttons.
    return reports.reportFlatRows(restaurantId, report, from, to, null);
  } else {
    throw new Error("unknown report");
  }
  return { columns, rows };
}

async function runSchedule(schedule, now = new Date()) {
  const { from, to } = reports.periodRange(schedule.period || "day");
  const { columns, rows } = await fetchReportData(schedule.restaurant_id, schedule.report, from, to);
  const csv = reports.toCsv(rows, columns);
  const topRows = rows.slice(0, 5);
  const summary = topRows.map((r) => Object.values(r).map((v) => String(v)).join(" | ")).join("\n");
  const text = `Attached is the ${schedule.report} report for ${from} to ${to}.\nTotal rows: ${rows.length}.\n\nTop rows:\n${summary || "(none)"}`;
  const smtp = await getSmtp(schedule.restaurant_id);
  const result = await sendEmail(smtp, {
    to: schedule.recipient_email,
    subject: `RMan report: ${schedule.report} (${from} to ${to})`,
    text,
    attachments: [{ filename: `${schedule.report}.csv`, content: csv, contentType: "text/csv" }],
  });
  if (result.ok) {
    await pool.query(
      "UPDATE email_schedules SET last_sent_at = now(), next_run_at = $1, updated_at = now() WHERE id = $2 AND restaurant_id = $3",
      [nextRunAt(schedule.hour_utc, now).toISOString(), schedule.id, schedule.restaurant_id]
    );
  } else {
    // Not sent (including `skipped` because SMTP is not configured): retry in
    // an hour without claiming last_sent_at, otherwise the report is silently
    // dropped and the schedule looks healthy.
    const retry = new Date(now.getTime() + 60 * 60 * 1000);
    await pool.query(
      "UPDATE email_schedules SET next_run_at = $1, updated_at = now() WHERE id = $2 AND restaurant_id = $3",
      [retry.toISOString(), schedule.id, schedule.restaurant_id]
    );
  }
  return result;
}

async function listSchedules(req, res) {
  try {
    const result = await pool.query(
      "SELECT * FROM email_schedules WHERE restaurant_id = $1 ORDER BY created_at DESC",
      [req.restaurant_id]
    );
    res.json({ schedules: result.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function createSchedule(req, res) {
  const body = req.body || {};
  const recipient = String(body.recipient_email || "").trim();
  if (!recipient || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(recipient)) {
    return res.status(400).json({ error: { code: "validation_error", message: "valid recipient_email required" } });
  }
  const report = VALID_REPORTS.includes(body.report) ? body.report : "sales";
  const period = VALID_PERIODS.includes(body.period) ? body.period : "day";
  const hour = Number.isInteger(body.hour_utc) ? body.hour_utc : 8;
  if (hour < 0 || hour > 23) {
    return res.status(400).json({ error: { code: "validation_error", message: "hour_utc must be 0-23" } });
  }
  const enabled = body.enabled !== false;
  try {
    const result = await pool.query(
      `INSERT INTO email_schedules (restaurant_id, recipient_email, report, period, hour_utc, enabled, next_run_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [req.restaurant_id, recipient, report, period, hour, enabled, nextRunAt(hour).toISOString()]
    );
    res.status(201).json({ schedule: result.rows[0] });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function updateSchedule(req, res) {
  const { id } = req.params;
  const body = req.body || {};
  try {
    const current = await pool.query(
      "SELECT * FROM email_schedules WHERE id = $1 AND restaurant_id = $2",
      [id, req.restaurant_id]
    );
    if (current.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "schedule not found" } });
    }
    const c = current.rows[0];
    const recipient = body.recipient_email != null ? String(body.recipient_email).trim() : c.recipient_email;
    const report = body.report != null && VALID_REPORTS.includes(body.report) ? body.report : c.report;
    const period = body.period != null && VALID_PERIODS.includes(body.period) ? body.period : c.period;
    const hour = body.hour_utc != null ? Number(body.hour_utc) : c.hour_utc;
    const enabled = typeof body.enabled === "boolean" ? body.enabled : c.enabled;
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
      return res.status(400).json({ error: { code: "validation_error", message: "hour_utc must be 0-23" } });
    }
    const nextRun = (hour !== c.hour_utc || enabled !== c.enabled)
      ? nextRunAt(hour).toISOString()
      : c.next_run_at;
    const result = await pool.query(
      `UPDATE email_schedules
          SET recipient_email=$1, report=$2, period=$3, hour_utc=$4, enabled=$5,
              next_run_at=$6, updated_at=now()
        WHERE id=$7 AND restaurant_id=$8 RETURNING *`,
      [recipient, report, period, hour, enabled, nextRun, id, req.restaurant_id]
    );
    res.json({ schedule: result.rows[0] });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function deleteSchedule(req, res) {
  const { id } = req.params;
  try {
    const result = await pool.query(
      "DELETE FROM email_schedules WHERE id = $1 AND restaurant_id = $2 RETURNING id",
      [id, req.restaurant_id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "schedule not found" } });
    }
    res.json({ message: "deleted" });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function runNow(req, res) {
  const { id } = req.params;
  try {
    const result = await pool.query(
      "SELECT * FROM email_schedules WHERE id = $1 AND restaurant_id = $2",
      [id, req.restaurant_id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "schedule not found" } });
    }
    const r = await runSchedule(result.rows[0]);
    res.json({ result: r });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function processDueSchedules(now = new Date(), limit = 25) {
  // Scheduler path: find due schedules across tenants, then run each one
  // inside its own tenant context on the normal pool.
  const due = await systemPool.query(
    `SELECT * FROM email_schedules
      WHERE enabled = true AND next_run_at IS NOT NULL AND next_run_at <= $1
      ORDER BY next_run_at LIMIT $2`,
    [now.toISOString(), limit]
  );
  const results = [];
  for (const row of due.rows) {
    try {
      results.push(await runWithTenant(row.restaurant_id, () => runSchedule(row, now)));
    } catch (err) {
      results.push({ ok: false, error: err.message });
    }
  }
  return { processed: results.length, results };
}

module.exports = {
  listSchedules,
  createSchedule,
  updateSchedule,
  deleteSchedule,
  runNow,
  processDueSchedules,
  runSchedule,
  nextRunAt,
  VALID_REPORTS,
  VALID_PERIODS,
};
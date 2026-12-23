"use strict";

const { handleError } = require("../lib/http-error");

const { pool } = require("../db/pool");
const config = require("../config");
const { loadRecipeCostsByMenuItem } = require("./recipes");
const path = require("node:path");

// Amiri draws Arabic, unlike the built-in Helvetica. Same files as the recipe
// card, so one font ships with the app.
const PDF_FONT_DIR = path.join(__dirname, "..", "..", "assets", "fonts");
const PDF_FONT_REGULAR = path.join(PDF_FONT_DIR, "Amiri-Regular.ttf");
const PDF_FONT_BOLD = path.join(PDF_FONT_DIR, "Amiri-Bold.ttf");

// Optional branch filter shared by the report endpoints. A branch that does
// not belong to the caller's restaurant is rejected instead of silently
// returning an empty or mixed report.
async function resolveBranch(req, res) {
  const branchId = req.query.branch_id || null;
  if (!branchId) return { valid: true, branchId: null };
  const check = await pool.query(
    "SELECT 1 FROM branches WHERE id = $1 AND restaurant_id = $2",
    [branchId, req.restaurant_id]
  );
  if (check.rows.length === 0) {
    res.status(400).json({
      error: { code: "validation_error", message: "invalid branch for this restaurant" },
    });
    return { valid: false };
  }
  return { valid: true, branchId };
}

// The restaurant operates on Asia/Riyadh time: a sale at 01:00 local belongs to
// that local day, not to the previous UTC day. Period boundaries are therefore
// computed in the restaurant's timezone, never from the server's UTC clock.
const REPORT_TIME_ZONE = config.reportTimeZone;

function todayInZone() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: REPORT_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function addDaysISO(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function periodRange(period) {
  const today = todayInZone();
  if (period === "week") {
    return { from: addDaysISO(today, -6), to: today };
  }
  if (period === "month") {
    return { from: `${today.slice(0, 7)}-01`, to: today };
  }
  if (period === "year") {
    return { from: `${today.slice(0, 4)}-01-01`, to: today };
  }
  return { from: today, to: today };
}

// Every report resolves its window the same way: explicit from/to wins, then a
// period, then the last 30 local days. Without this each endpoint quietly
// reported a different range (top items used all time, sales 30 days, ...).
function reportRange(req) {
  const { from, to, period } = req.query;
  if (from || to) {
    const today = todayInZone();
    return { from: from || addDaysISO(today, -29), to: to || today };
  }
  if (period) return periodRange(period);
  const today = todayInZone();
  return { from: addDaysISO(today, -29), to: today };
}

// Money totals for one local window. The KPI card and its previous-period
// comparison both read them here, so revenue means the same thing on both
// sides: collected payments minus approved refunds.
async function salesTotals(restaurantId, from, to, branchId) {
  const result = await pool.query(
    `SELECT
       (SELECT COALESCE(SUM(grand_total), 0) FROM orders
         WHERE restaurant_id = $1 AND status <> 'cancelled'
           AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
           AND ($4::uuid IS NULL OR branch_id = $4::uuid)) AS invoiced,
       (SELECT COUNT(*) FROM orders
         WHERE restaurant_id = $1 AND status <> 'cancelled'
           AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
           AND ($4::uuid IS NULL OR branch_id = $4::uuid))::int AS orders_count,
       (SELECT COALESCE(SUM(amount), 0) FROM payments
         WHERE restaurant_id = $1
           AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
           AND ($4::uuid IS NULL OR EXISTS (
             SELECT 1 FROM orders o WHERE o.id = payments.order_id AND o.branch_id = $4::uuid))) AS collected,
       (SELECT COALESCE(SUM(amount), 0) FROM refunds
         WHERE restaurant_id = $1 AND status = 'approved'
           AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
           AND ($4::uuid IS NULL OR EXISTS (
             SELECT 1 FROM orders o WHERE o.id = refunds.order_id AND o.branch_id = $4::uuid))) AS refunded`,
    [restaurantId, from, to, branchId]
  );
  const r = result.rows[0];
  const invoiced = Number(r.invoiced);
  const collected = Number(r.collected);
  const refunded = Number(r.refunded);
  return { invoiced, collected, refunded, revenue: collected - refunded, orders_count: r.orders_count };
}

// A change in percent, or null when the previous window had nothing to compare.
function changePct(now, before) {
  if (!Number.isFinite(before) || before <= 0) return null;
  return Math.round(((now - before) / before) * 1000) / 10;
}

async function kpis(req, res) {
  const { period = "today" } = req.query;
  const { from, to } =
    req.query.from || req.query.to ? reportRange(req) : periodRange(period);
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  try {
    // "revenue" is net cash truth: collected payments minus approved refunds.
    // "invoiced" is the order total, which may include unpaid orders.
    const r = await salesTotals(req.restaurant_id, from, to, branch.branchId);
    const newCustomersResult = await pool.query(
      `SELECT COUNT(*)::int AS c FROM customers
        WHERE restaurant_id = $1 AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date`,
      [req.restaurant_id, from, to]
    );
    const profitResult = await pool.query(
      `SELECT COALESCE(SUM(oi.qty * (mi.price -
                 CASE WHEN v.ingredient_count > 0 AND v.ingredient_cost IS NOT NULL
                      THEN v.ingredient_cost
                      ELSE COALESCE(mi.cost, 0) END)), 0) AS gross_profit
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         JOIN menu_items mi ON mi.id = oi.menu_item_id
         LEFT JOIN v_menu_item_cost v ON v.menu_item_id = mi.id
        WHERE o.restaurant_id = $1 AND o.status <> 'cancelled'
          AND (o.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
          AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)`,
      [req.restaurant_id, from, to, branch.branchId]
    );
    // The window just before this one, of the same number of local days, so
    // the owner can read the card as a trend and not as a lone number.
    const spanDays = Math.max(
      1,
      Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1
    );
    const prevTo = addDaysISO(from, -1);
    const prevFrom = addDaysISO(prevTo, -(spanDays - 1));
    const prev = await salesTotals(req.restaurant_id, prevFrom, prevTo, branch.branchId);
    const previous = {
      from: prevFrom,
      to: prevTo,
      revenue: Math.round(prev.revenue * 100) / 100,
      invoiced: Math.round(prev.invoiced * 100) / 100,
      orders_count: prev.orders_count,
      avg_order: prev.orders_count > 0 ? Math.round((prev.invoiced / prev.orders_count) * 100) / 100 : 0,
    };
    const invoiced = Number(r.invoiced);
    const revenue = Math.round(r.revenue * 100) / 100;
    const ordersCount = r.orders_count;
    const avgOrder = ordersCount > 0 ? invoiced / ordersCount : 0;
    res.json({
      period,
      from,
      to,
      kpis: {
        revenue,
        invoiced,
        collected: r.collected,
        refunded: r.refunded,
        orders_count: ordersCount,
        avg_order: avgOrder,
        new_customers: newCustomersResult.rows[0].c,
        gross_profit: Number(profitResult.rows[0].gross_profit),
      },
      previous,
      changes: {
        revenue_pct: changePct(revenue, previous.revenue),
        orders_pct: changePct(ordersCount, previous.orders_count),
        avg_order_pct: changePct(avgOrder, previous.avg_order),
      },
    });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function sales(req, res) {
  const { group = "day" } = req.query;
  const { from: f, to: t } = reportRange(req);
  const trunc = group === "month" ? "month" : group === "week" ? "week" : "day";
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  try {
    const result = await pool.query(
      `WITH flows AS (
         SELECT date_trunc($4, created_at)::date AS bucket,
                COUNT(*)::int AS orders_count,
                COALESCE(SUM(grand_total), 0) AS invoiced,
                0::numeric AS collected,
                0::numeric AS refunded
           FROM orders
          WHERE restaurant_id = $1 AND status <> 'cancelled'
            AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
            AND ($5::uuid IS NULL OR branch_id = $5::uuid)
          GROUP BY 1
         UNION ALL
         SELECT date_trunc($4, created_at)::date, 0, 0, SUM(amount), 0
           FROM payments
          WHERE restaurant_id = $1
            AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
            AND ($5::uuid IS NULL OR EXISTS (
              SELECT 1 FROM orders o WHERE o.id = payments.order_id AND o.branch_id = $5::uuid))
          GROUP BY 1
         UNION ALL
         SELECT date_trunc($4, created_at)::date, 0, 0, 0, SUM(amount)
           FROM refunds
          WHERE restaurant_id = $1 AND status = 'approved'
            AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
            AND ($5::uuid IS NULL OR EXISTS (
              SELECT 1 FROM orders o WHERE o.id = refunds.order_id AND o.branch_id = $5::uuid))
          GROUP BY 1
       )
       SELECT bucket,
              SUM(orders_count)::int AS orders_count,
              SUM(invoiced) AS invoiced,
              SUM(collected) - SUM(refunded) AS revenue
         FROM flows GROUP BY bucket ORDER BY bucket`,
      [req.restaurant_id, f, t, trunc, branch.branchId]
    );
    res.json({ from: f, to: t, group: trunc, series: result.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function topItems(req, res) {
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const { from, to } = reportRange(req);
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  try {
    const result = await pool.query(
      `SELECT mi.id, mi.name, SUM(oi.qty)::int AS qty_sold,
              COALESCE(SUM(oi.line_total), 0) AS revenue
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         JOIN menu_items mi ON mi.id = oi.menu_item_id
        WHERE o.restaurant_id = $1 AND o.status <> 'cancelled'
          AND (o.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $4::date AND $5::date
          AND ($3::uuid IS NULL OR o.branch_id = $3::uuid)
        GROUP BY mi.id, mi.name
        ORDER BY qty_sold DESC
        LIMIT $2`,
      [req.restaurant_id, limit, branch.branchId, from, to]
    );
    res.json({ from, to, items: result.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function paymentBreakdown(req, res) {
  const { from, to } = reportRange(req);
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  try {
    const result = await pool.query(
      `WITH flows AS (
         SELECT method, amount, 0::numeric AS refunded, 1 AS is_payment
           FROM payments WHERE restaurant_id = $1
             AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $3::date AND $4::date
             AND ($2::uuid IS NULL OR EXISTS (
               SELECT 1 FROM orders o WHERE o.id = payments.order_id AND o.branch_id = $2::uuid))
         UNION ALL
         SELECT refund_method AS method, 0::numeric, amount, 0
           FROM refunds WHERE restaurant_id = $1 AND status = 'approved'
             AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $3::date AND $4::date
             AND ($2::uuid IS NULL OR EXISTS (
               SELECT 1 FROM orders o WHERE o.id = refunds.order_id AND o.branch_id = $2::uuid))
       )
       SELECT method,
              SUM(is_payment)::int AS count,
              SUM(amount) AS gross,
              SUM(refunded) AS refunded,
              SUM(amount) - SUM(refunded) AS total
         FROM flows GROUP BY method ORDER BY total DESC`,
      [req.restaurant_id, branch.branchId, from, to]
    );
    res.json({ from, to, breakdown: result.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function hourly(req, res) {
  const date = req.query.date || todayInZone();
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  try {
    // The local hour, not the server's UTC hour, and no cancelled orders: the
    // rush chart must match the sales report for the same day.
    const result = await pool.query(
      `SELECT EXTRACT(HOUR FROM created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::int AS hour,
              COUNT(*)::int AS orders_count
         FROM orders
        WHERE restaurant_id = $1 AND status <> 'cancelled'
          AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date = $2::date
          AND ($3::uuid IS NULL OR branch_id = $3::uuid)
        GROUP BY hour ORDER BY hour`,
      [req.restaurant_id, date, branch.branchId]
    );
    res.json({ date, hourly: result.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function orderTypes(req, res) {
  const { from, to } = reportRange(req);
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  try {
    const result = await pool.query(
      `SELECT order_type, COUNT(*)::int AS count, COALESCE(SUM(grand_total), 0) AS revenue
         FROM orders
        WHERE restaurant_id = $1 AND status <> 'cancelled'
          AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $3::date AND $4::date
          AND ($2::uuid IS NULL OR branch_id = $2::uuid)
        GROUP BY order_type`,
      [req.restaurant_id, branch.branchId, from, to]
    );
    res.json({ from, to, types: result.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function reconciliation(req, res) {
  const { from, to } = reportRange(req);
  const f = from;
  const t = to;
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  try {
    const totalsRes = await pool.query(
      `SELECT
         (SELECT COALESCE(SUM(grand_total),0) FROM orders
           WHERE restaurant_id=$1 AND status <> 'cancelled'
             AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
             AND ($4::uuid IS NULL OR branch_id = $4::uuid)) AS invoiced,
         (SELECT COALESCE(SUM(amount),0) FROM payments
           WHERE restaurant_id=$1
             AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
             AND ($4::uuid IS NULL OR EXISTS (
               SELECT 1 FROM orders o WHERE o.id = payments.order_id AND o.branch_id = $4::uuid))) AS collected,
         (SELECT COALESCE(SUM(amount),0) FROM refunds
           WHERE restaurant_id=$1 AND status='approved'
             AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
             AND ($4::uuid IS NULL OR EXISTS (
               SELECT 1 FROM orders o WHERE o.id = refunds.order_id AND o.branch_id = $4::uuid))) AS refunded`,
      [req.restaurant_id, f, t, branch.branchId]
    );
    const byMethodRes = await pool.query(
      `SELECT method, COALESCE(SUM(amount),0) AS collected
         FROM payments
        WHERE restaurant_id=$1 AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
          AND ($4::uuid IS NULL OR EXISTS (
            SELECT 1 FROM orders o WHERE o.id = payments.order_id AND o.branch_id = $4::uuid))
        GROUP BY method ORDER BY method`,
      [req.restaurant_id, f, t, branch.branchId]
    );
    const r = totalsRes.rows[0];
    const invoiced = Number(r.invoiced);
    const collected = Number(r.collected);
    const refunded = Number(r.refunded);
    res.json({
      from: f,
      to: t,
      totals: {
        invoiced,
        collected,
        refunded,
        net_collected: collected - refunded,
        variance: collected - refunded - invoiced,
      },
      by_method: byMethodRes.rows.map((row) => ({
        method: row.method,
        collected: Number(row.collected),
      })),
    });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function byBranch(req, res) {
  try {
    const result = await pool.query(
      `SELECT b.id AS branch_id, b.name AS branch_name,
              COUNT(o.id)::int AS orders_count,
              COALESCE(SUM(o.grand_total),0) AS revenue
         FROM branches b
         LEFT JOIN orders o ON o.branch_id = b.id AND o.status <> 'cancelled'
        WHERE b.restaurant_id = $1
        GROUP BY b.id, b.name
        ORDER BY b.name`,
      [req.restaurant_id]
    );
    res.json({ branches: result.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

function toCsv(rows, columns) {
  const header = columns.join(",");
  const lines = rows.map((r) =>
    columns
      .map((c) => {
        const v = r[c];
        if (v === null || v === undefined) return "";
        const s = String(v).replace(/"/g, '""');
        return /[",\n]/.test(s) ? `"${s}"` : s;
      })
      .join(",")
  );
  return [header, ...lines].join("\n") + "\n";
}

async function exportReport(req, res) {
  const report = String(req.query.report || "sales").toLowerCase();
  const { from, to } = reportRange(req);
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  try {
    const format = String(req.query.format || "csv").toLowerCase();
    let columns = [];
    let rows = [];
    let filename = `${report}.${format === "pdf" ? "pdf" : "csv"}`;
    if (report === "sales") {
      const result = await pool.query(
        `SELECT created_at::date AS date, COUNT(*)::int AS orders_count, COALESCE(SUM(grand_total),0) AS invoiced
           FROM orders WHERE restaurant_id = $1 AND status <> 'cancelled'
             AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
             AND ($4::uuid IS NULL OR branch_id = $4::uuid)
           GROUP BY created_at::date ORDER BY created_at::date`,
        [req.restaurant_id, from, to, branch.branchId]
      );
      columns = ["date", "orders_count", "invoiced"];
      rows = result.rows;
    } else if (report === "top-items") {
      const result = await pool.query(
        `SELECT mi.name, SUM(oi.qty)::int AS qty_sold, COALESCE(SUM(oi.line_total),0) AS revenue
           FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN menu_items mi ON mi.id = oi.menu_item_id
          WHERE o.restaurant_id = $1 AND o.status <> 'cancelled'
            AND (o.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
            AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
          GROUP BY mi.name ORDER BY qty_sold DESC`,
        [req.restaurant_id, from, to, branch.branchId]
      );
      columns = ["name", "qty_sold", "revenue"];
      rows = result.rows;
    } else if (report === "payment-breakdown") {
      const result = await pool.query(
        `SELECT method, COUNT(*)::int AS count, COALESCE(SUM(amount),0) AS total
           FROM payments WHERE restaurant_id = $1 AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
             AND ($4::uuid IS NULL OR EXISTS (
               SELECT 1 FROM orders o WHERE o.id = payments.order_id AND o.branch_id = $4::uuid))
           GROUP BY method ORDER BY total DESC`,
        [req.restaurant_id, from, to, branch.branchId]
      );
      columns = ["method", "count", "total"];
      rows = result.rows;
    } else if (report === "reconciliation") {
      const result = await pool.query(
        `SELECT created_at::date AS date, COALESCE(SUM(grand_total),0) AS invoiced
           FROM orders WHERE restaurant_id = $1 AND status <> 'cancelled'
             AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
             AND ($4::uuid IS NULL OR branch_id = $4::uuid)
           GROUP BY created_at::date ORDER BY created_at::date`,
        [req.restaurant_id, from, to, branch.branchId]
      );
      columns = ["date", "invoiced"];
      rows = result.rows;
    } else if (report === "orders") {
      const result = await pool.query(
        `SELECT o.id, o.order_type, o.status, o.payment_status, o.grand_total, o.created_at,
                c.name AS customer_name
           FROM orders o LEFT JOIN customers c ON c.id = o.customer_id
          WHERE o.restaurant_id = $1 AND (o.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
            AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
          ORDER BY o.created_at DESC`,
        [req.restaurant_id, from, to, branch.branchId]
      );
      columns = ["id", "order_type", "status", "payment_status", "grand_total", "created_at", "customer_name"];
      rows = result.rows;
    } else if (report === "sla") {
      rows = (await slaRows(req.restaurant_id, from, to, branch.branchId)).filter(
        (r) => r.total_seconds !== null
      );
      columns = ["id", "order_type", "day", "confirm_seconds", "prep_seconds", "total_seconds"];
    } else if (report === "kitchen-performance") {
      // Re-run the aggregation to get flat rows for CSV.
      const kp = await pool.query(
        `WITH firsts AS (
           SELECT o.id,
                  MIN(l.created_at) FILTER (WHERE l.to_status = 'confirmed') AS confirmed_at,
                  MIN(l.created_at) FILTER (WHERE l.to_status = 'ready') AS ready_at,
                  o.created_at
             FROM orders o
             LEFT JOIN order_status_log l ON l.order_id = o.id
            WHERE o.restaurant_id = $1 AND o.status <> 'cancelled'
              AND (o.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
              AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
            GROUP BY o.id, o.created_at
         ),
         timed AS (
           SELECT id,
                  CASE WHEN ready_at IS NOT NULL THEN
                    GREATEST(0, EXTRACT(EPOCH FROM (ready_at - COALESCE(confirmed_at, created_at))))
                  END AS prep_seconds
             FROM firsts
         )
         SELECT mi.name AS item, COALESCE(c.station, 'kitchen') AS station,
                COUNT(*)::int AS orders,
                COALESCE(AVG(t.prep_seconds), 0)::int AS avg_prep_seconds
           FROM timed t
           JOIN order_items oi ON oi.order_id = t.id
           JOIN menu_items mi ON mi.id = oi.menu_item_id
           LEFT JOIN categories c ON c.id = mi.category_id
          WHERE t.prep_seconds IS NOT NULL
          GROUP BY mi.name, COALESCE(c.station, 'kitchen')
          ORDER BY avg_prep_seconds DESC`,
        [req.restaurant_id, from, to, branch.branchId]
      );
      columns = ["item", "station", "orders", "avg_prep_seconds"];
      rows = kp.rows;
    } else if (report === "cancellations") {
      const result = await pool.query(
        `WITH base AS (
           SELECT oi.cancel_reason_code AS code,
                  cr.name AS reason_name, cr.name_en AS reason_name_en,
                  oi.production_unit_id AS unit_id,
                  pu.name AS unit_name, pu.name_en AS unit_name_en,
                  oi.cancelled_by AS staff_id, st.name AS staff_name,
                  oi.qty, oi.line_total
             FROM order_items oi
             JOIN orders o ON o.id = oi.order_id
             LEFT JOIN cancel_reasons cr
               ON cr.restaurant_id = oi.restaurant_id
              AND lower(cr.code) = lower(oi.cancel_reason_code)
             LEFT JOIN production_units pu ON pu.id = oi.production_unit_id
             LEFT JOIN staff st ON st.id = oi.cancelled_by
            WHERE oi.restaurant_id = $1 AND oi.status = 'cancelled'
              AND (COALESCE(oi.cancelled_at, o.created_at) AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
              AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
         )
         SELECT 'reason' AS grouping,
                COALESCE(reason_name, reason_name_en, code, 'بدون سبب محدد') AS name,
                COUNT(*)::int AS lines,
                COALESCE(SUM(qty), 0) AS qty,
                COALESCE(SUM(line_total), 0) AS value
           FROM base GROUP BY code, reason_name, reason_name_en
         UNION ALL
         SELECT 'unit' AS grouping,
                COALESCE(unit_name, unit_name_en, 'بدون وحدة') AS name,
                COUNT(*)::int AS lines,
                COALESCE(SUM(qty), 0) AS qty,
                COALESCE(SUM(line_total), 0) AS value
           FROM base GROUP BY unit_id, unit_name, unit_name_en
         UNION ALL
         SELECT 'staff' AS grouping,
                COALESCE(staff_name, 'غير معروف') AS name,
                COUNT(*)::int AS lines,
                COALESCE(SUM(qty), 0) AS qty,
                COALESCE(SUM(line_total), 0) AS value
           FROM base GROUP BY staff_id, staff_name
         ORDER BY grouping, lines DESC`,
        [req.restaurant_id, from, to, branch.branchId]
      );
      columns = ["grouping", "name", "lines", "qty", "value"];
      rows = result.rows;
    } else if (report === "recalls") {
      ({ columns, rows } = await reportFlatRows(
        req.restaurant_id,
        "recalls",
        from,
        to,
        branch.branchId
      ));
    } else if (report === "ledger") {
      const lr = await pool.query(
        `WITH pay AS (
           SELECT p.id, p.created_at, 'payment'::text AS entry_type,
                  o.order_number::text AS reference, p.method AS method,
                  p.amount AS amount, o.branch_id AS branch_id,
                  p.shift_id AS shift_id, COALESCE(s.name, '') AS staff_name
             FROM payments p JOIN orders o ON o.id = p.order_id
             LEFT JOIN staff s ON s.id = p.received_by
            WHERE p.restaurant_id = $1
              AND (p.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
              AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
         ),
         ref AS (
           SELECT r.id, COALESCE(r.approved_at, r.created_at) AS created_at,
                  'refund'::text AS entry_type, o.order_number::text AS reference,
                  r.refund_method AS method, (-r.amount) AS amount,
                  o.branch_id AS branch_id, r.shift_id AS shift_id,
                  COALESCE(sa.name, sr.name, '') AS staff_name
             FROM refunds r JOIN orders o ON o.id = r.order_id
             LEFT JOIN staff sa ON sa.id = r.approved_by
             LEFT JOIN staff sr ON sr.id = r.requested_by
            WHERE r.restaurant_id = $1 AND r.status = 'approved'
              AND (COALESCE(r.approved_at, r.created_at) AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
              AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
         ),
         cm AS (
           SELECT cm.id, cm.created_at, 'cash_movement'::text AS entry_type,
                  cm.reason_code AS reference, cm.kind AS method,
                  (-cm.amount) AS amount, st.staff_branch AS branch_id,
                  cm.shift_id AS shift_id, COALESCE(s.name, '') AS staff_name
             FROM cash_movements cm
             LEFT JOIN shifts sh ON sh.id = cm.shift_id
             LEFT JOIN staff s ON s.id = cm.created_by
             LEFT JOIN (SELECT id, branch_id AS staff_branch FROM staff) st ON st.id = sh.staff_id
            WHERE cm.restaurant_id = $1
              AND (cm.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
              AND ($4::uuid IS NULL OR st.staff_branch = $4::uuid)
         ),
         oc AS (
           SELECT sh.id, sh.opened_at AS created_at, 'opening_cash'::text AS entry_type,
                  sh.id::text AS reference, 'cash'::text AS method,
                  sh.opening_cash AS amount, st.staff_branch AS branch_id,
                  sh.id AS shift_id, COALESCE(s.name, '') AS staff_name
             FROM shifts sh
             LEFT JOIN staff s ON s.id = sh.staff_id
             LEFT JOIN (SELECT id, branch_id AS staff_branch FROM staff) st ON st.id = sh.staff_id
            WHERE sh.restaurant_id = $1
              AND (sh.opened_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
              AND ($4::uuid IS NULL OR st.staff_branch = $4::uuid)
         ),
         all_entries AS (
           SELECT * FROM pay UNION ALL SELECT * FROM ref UNION ALL SELECT * FROM cm UNION ALL SELECT * FROM oc
         )
         SELECT created_at, entry_type, reference, method, amount, staff_name, shift_id, branch_id
           FROM all_entries ORDER BY created_at ASC, id ASC`,
        [req.restaurant_id, from, to, branch.branchId]
      );
      columns = ["created_at", "entry_type", "reference", "method", "amount", "staff_name", "shift_id"];
      rows = lr.rows;
    } else if (report === "daily-pl") {
      const { computePl } = require("./daily-pl");
      const pl = await computePl(req.restaurant_id, branch.branchId, from, to);
      columns = [
        "date",
        "orders_count",
        "revenue",
        "cogs",
        "gross_profit",
        "expenses",
        "net_profit",
      ];
      rows = [
        {
          date: `${from} → ${to}`,
          orders_count: pl.orders_count,
          revenue: pl.revenue,
          cogs: pl.cogs,
          gross_profit: pl.gross_profit,
          expenses: pl.expenses.total,
          net_profit: pl.net_profit,
        },
        ...pl.trend,
      ];
      filename = `daily-pl.${format === "pdf" ? "pdf" : "csv"}`;
    } else if (report === "stock-variance") {
      const { computeStockVariance } = require("./stock-variance");
      const variance = await computeStockVariance(req.restaurant_id, branch.branchId, from, to);
      columns = [
        "item",
        "unit",
        "opening",
        "received",
        "theoretical",
        "closing",
        "actual",
        "variance_qty",
        "variance_value",
        "measured",
      ];
      rows = variance.rows;
      filename = `stock-variance.${format === "pdf" ? "pdf" : "csv"}`;
    } else {
      return res.status(400).json({ error: { code: "validation_error", message: "unknown report" } });
    }
    if (format === "pdf") {
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      const PDFDocument = require("pdfkit");
      const doc = new PDFDocument({ margin: 40, size: "A4" });
      // The built-in Helvetica has no Arabic glyphs, so an Arabic report came
      // out blank. These are the same Amiri files the recipe card uses.
      doc.registerFont("ReportRegular", PDF_FONT_REGULAR);
      doc.registerFont("ReportBold", PDF_FONT_BOLD);
      doc.pipe(res);
      doc.font("ReportBold").fontSize(14).text(`${report} — ${from} → ${to}`, { align: "center" });
      doc.moveDown(1);
      const colWidth = 515 / Math.max(1, columns.length);
      let y = doc.y;
      doc.font("ReportBold").fontSize(9);
      columns.forEach((c, i) => doc.text(String(c), 40 + i * colWidth, y, { width: colWidth }));
      y += 14;
      doc.font("ReportRegular").fontSize(8);
      for (const r of rows) {
        columns.forEach((c, i) =>
          doc.text(String(r[c] === null || r[c] === undefined ? "" : r[c]), 40 + i * colWidth, y, { width: colWidth })
        );
        y += 12;
        if (y > 760) {
          doc.addPage();
          y = 40;
        }
      }
      doc.end();
      return;
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(toCsv(rows, columns));
  } catch (err) {
    handleError(res, err, req);
  }
}

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

async function menuEngineering(req, res) {
  const { from, to } = reportRange(req);
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  try {
    const result = await pool.query(
      `SELECT mi.id, mi.name, mi.price,
              COALESCE(v.ingredient_cost, mi.cost, 0) AS base_cost,
              COALESCE(mi.waste_rate_pct, 0) AS waste_rate_pct,
              COALESCE(mi.extra_labor, 0) + COALESCE(mi.extra_overhead, 0) AS extras,
              SUM(oi.qty)::int AS qty_sold,
              COALESCE(SUM(oi.line_total), 0) AS revenue
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         JOIN menu_items mi ON mi.id = oi.menu_item_id
         LEFT JOIN v_menu_item_cost v ON v.menu_item_id = mi.id
        WHERE o.restaurant_id = $1 AND o.status <> 'cancelled'
          AND (o.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
          AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
        GROUP BY mi.id, mi.name, mi.price, v.ingredient_cost, mi.cost, mi.waste_rate_pct, mi.extra_labor, mi.extra_overhead`,
      [req.restaurant_id, from, to, branch.branchId]
    );

    // Prefer the linked recipe cost (waste, packaging and extras included in
    // one direct cost per portion) and fall back to the legacy view.
    const recipeCosts = await loadRecipeCostsByMenuItem(req.restaurant_id);
    const rows = result.rows.map((r) => {
      const recipeCost = recipeCosts.get(r.id);
      const waste = Number(r.waste_rate_pct || 0);
      const base = Number(r.base_cost || 0);
      const extras = Number(r.extras || 0);
      const useRecipe = recipeCost != null;
      const foodCostPerUnit = useRecipe ? recipeCost : base * (1 + waste / 100) + extras;
      const qtySold = Number(r.qty_sold || 0);
      const revenue = Number(r.revenue || 0);
      const totalFoodCost = foodCostPerUnit * qtySold;
      const marginPerUnit = Number(r.price || 0) - foodCostPerUnit;
      const totalMargin = marginPerUnit * qtySold;
      return {
        id: r.id,
        name: r.name,
        price: Number(r.price || 0),
        qty_sold: qtySold,
        revenue,
        food_cost_per_unit: Math.round(foodCostPerUnit * 100) / 100,
        total_food_cost: Math.round(totalFoodCost * 100) / 100,
        contribution_margin: Math.round(marginPerUnit * 100) / 100,
        total_margin: Math.round(totalMargin * 100) / 100,
        cost_source: useRecipe ? "recipe" : "legacy",
      };
    });

    const medQty = median(rows.map((r) => r.qty_sold));
    const medMargin = median(rows.map((r) => r.contribution_margin));

    const classified = rows.map((r) => {
      const highPop = r.qty_sold >= medQty;
      const highMargin = r.contribution_margin >= medMargin;
      let classification;
      let recommendation;
      if (highPop && highMargin) {
        classification = "star";
        recommendation = "keep";
      } else if (highPop && !highMargin) {
        classification = "plowhorse";
        recommendation = "raise price or reduce cost";
      } else if (!highPop && highMargin) {
        classification = "puzzle";
        recommendation = "promote";
      } else {
        classification = "dog";
        recommendation = "remove or rework";
      }
      return { ...r, classification, recommendation };
    });

    res.json({ from, to, medians: { qty: medQty, margin: medMargin }, items: classified });
  } catch (err) {
    handleError(res, err, req);
  }
}

// Service-level timing from the order status log: how long an order takes to
// be accepted, prepared and served, and how many orders meet the target.
// A target is in minutes; the defaults match a normal kitchen (15 min to
// prepare, 5 min to serve).
function parseTarget(value, fallback) {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > 240) {
    const err = new Error("invalid SLA target");
    err.status = 400;
    throw err;
  }
  return n;
}

function secondsOrNull(v) {
  return v === null || v === undefined ? null : Math.round(Number(v));
}

function summarize(values, targetSeconds) {
  const list = values.filter((v) => v !== null).sort((a, b) => a - b);
  if (!list.length) {
    return { count: 0, avg_seconds: null, median_seconds: null, p90_seconds: null, within_target: 0, compliance_pct: null };
  }
  const sum = list.reduce((acc, v) => acc + v, 0);
  // Nearest-rank p90: the worst value that still sits inside the top 10%.
  const p90 = list[Math.max(0, Math.ceil(0.9 * list.length) - 1)];
  const within = list.filter((v) => v <= targetSeconds).length;
  return {
    count: list.length,
    avg_seconds: Math.round(sum / list.length),
    median_seconds: Math.round(median(list)),
    p90_seconds: Math.round(p90),
    within_target: within,
    compliance_pct: Math.round((within / list.length) * 1000) / 10,
  };
}

function slaTimings(req, res) {
  let prepTarget;
  let serveTarget;
  try {
    prepTarget = parseTarget(req.query.prep_target_min, 15);
    serveTarget = parseTarget(req.query.serve_target_min, 5);
  } catch (e) {
    res.status(400).json({ error: { code: "validation_error", message: e.message } });
    return { ok: false };
  }
  return { ok: true, prepTarget, serveTarget };
}

// One row per order with timings in seconds. A timing is null when its status
// was never logged, so an order still in progress is not counted as instant.
async function slaRows(restaurantId, from, to, branchId) {
  const result = await pool.query(
    `WITH firsts AS (
       SELECT o.id, o.order_type, o.created_at,
              MIN(l.created_at) FILTER (WHERE l.to_status = 'confirmed') AS confirmed_at,
              MIN(l.created_at) FILTER (WHERE l.to_status = 'ready') AS ready_at,
              MIN(l.created_at) FILTER (WHERE l.to_status = 'served') AS served_at
         FROM orders o
         LEFT JOIN order_status_log l ON l.order_id = o.id
        WHERE o.restaurant_id = $1 AND o.status <> 'cancelled'
          AND (o.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
          AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
        GROUP BY o.id, o.order_type, o.created_at
     ), timed AS (
       SELECT id, order_type, created_at,
              CASE WHEN confirmed_at IS NOT NULL THEN
                GREATEST(0, EXTRACT(EPOCH FROM (confirmed_at - created_at)))
              END AS confirm_seconds,
              CASE WHEN COALESCE(ready_at, served_at) IS NOT NULL THEN
                GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(ready_at, served_at) - COALESCE(confirmed_at, created_at))))
              END AS prep_seconds,
              CASE WHEN served_at IS NOT NULL THEN
                GREATEST(0, EXTRACT(EPOCH FROM (served_at - COALESCE(ready_at, confirmed_at, created_at))))
              END AS serve_seconds,
              CASE WHEN COALESCE(served_at, ready_at) IS NOT NULL THEN
                GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(served_at, ready_at) - created_at)))
              END AS total_seconds,
              (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date::text AS day
         FROM firsts
     )
     SELECT id, order_type, day, confirm_seconds, prep_seconds, serve_seconds, total_seconds
       FROM timed
      ORDER BY created_at`,
    [restaurantId, from, to, branchId]
  );
  return result.rows;
}

async function sla(req, res) {
  const timings = slaTimings(req, res);
  if (!timings.ok) return;
  const { from, to } = reportRange(req);
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  try {
    const rows = await slaRows(req.restaurant_id, from, to, branch.branchId);
    const pick = (key) => rows.map((r) => secondsOrNull(r[key]));
    const prepTargetSec = timings.prepTarget * 60;
    const serveTargetSec = timings.serveTarget * 60;

    const summary = {
      orders_total: rows.length,
      completed: rows.filter((r) => r.total_seconds !== null).length,
      confirm: summarize(pick("confirm_seconds"), 120),
      prep: summarize(pick("prep_seconds"), prepTargetSec),
      serve: summarize(pick("serve_seconds"), serveTargetSec),
      total: summarize(pick("total_seconds"), prepTargetSec + serveTargetSec),
      targets: { prep_min: timings.prepTarget, serve_min: timings.serveTarget },
    };

    const byDay = new Map();
    for (const r of rows) {
      const key = String(r.day);
      if (!byDay.has(key)) byDay.set(key, []);
      byDay.get(key).push(r);
    }
    const days = Array.from(byDay.entries()).map(([day, list]) => {
      const avg = (key) => {
        const vals = list.map((r) => secondsOrNull(r[key])).filter((v) => v !== null);
        return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
      };
      return {
        day,
        orders_count: list.length,
        avg_prep_seconds: avg("prep_seconds"),
        avg_serve_seconds: avg("serve_seconds"),
        avg_total_seconds: avg("total_seconds"),
      };
    });

    res.json({ from, to, summary, days });
  } catch (err) {
    handleError(res, err, req);
  }
}

// Kitchen performance: preparation time broken down by menu item and by
// kitchen station. Reuses the SLA timing logic but groups by item/station so
// slow items and stations stand out.
async function kitchenPerformance(req, res) {
  let prepTarget;
  try {
    prepTarget = parseTarget(req.query.prep_target_min, 15);
  } catch (e) {
    return res.status(400).json({ error: { code: "validation_error", message: e.message } });
  }
  const { from, to } = reportRange(req);
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  const stationFilter = req.query.station ? String(req.query.station) : null;
  try {
    // A line's own ready time wins. Lines from before migration 71 never had a
    // per-line state, so a still-pending line falls back to its order's ready
    // time and older reports keep their numbers.
    const result = await pool.query(
      `WITH firsts AS (
         SELECT o.id, o.branch_id,
                o.created_at,
                MIN(l.created_at) FILTER (WHERE l.to_status = 'confirmed') AS confirmed_at,
                MIN(l.created_at) FILTER (WHERE l.to_status = 'ready') AS order_ready_at
           FROM orders o
           LEFT JOIN order_status_log l ON l.order_id = o.id
          WHERE o.restaurant_id = $1 AND o.status <> 'cancelled'
            AND (o.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
            AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
          GROUP BY o.id, o.branch_id, o.created_at
       ),
       timed AS (
         SELECT f.id, f.branch_id,
                COALESCE(f.confirmed_at, f.created_at) AS start_at,
                COALESCE(oi.ready_at, f.order_ready_at) AS ready_at,
                oi.id AS item_id, oi.name_snapshot, oi.menu_item_id,
                oi.production_unit_id, oi.status AS item_status,
                CASE WHEN COALESCE(oi.ready_at, f.order_ready_at) IS NOT NULL THEN
                  GREATEST(0, EXTRACT(EPOCH FROM (
                    COALESCE(oi.ready_at, f.order_ready_at) - COALESCE(f.confirmed_at, f.created_at))))
                END AS prep_seconds
           FROM firsts f
           JOIN order_items oi ON oi.order_id = f.id
          WHERE oi.status <> 'cancelled'
       )
       SELECT t.id AS order_id, t.prep_seconds,
              t.item_id, COALESCE(mi.name, t.name_snapshot) AS item_name,
              COALESCE(pu.station_kind, c.station, 'kitchen') AS station,
              pu.id AS unit_id, pu.name AS unit_name, pu.name_en AS unit_name_en
         FROM timed t
         LEFT JOIN menu_items mi ON mi.id = t.menu_item_id
         LEFT JOIN categories c ON c.id = mi.category_id
         LEFT JOIN production_units pu ON pu.id = t.production_unit_id
        WHERE t.prep_seconds IS NOT NULL
          AND (t.item_status IN ('ready', 'served') OR t.item_status = 'pending')
          AND ($5::text IS NULL OR COALESCE(pu.station_kind, c.station, 'kitchen') = $5::text)`,
      [req.restaurant_id, from, to, branch.branchId, stationFilter]
    );

    // Group prep seconds by item.
    const byItem = new Map();
    const byStation = new Map();
    const byUnit = new Map();
    for (const r of result.rows) {
      const ps = Number(r.prep_seconds);
      if (!byItem.has(r.item_id)) {
        byItem.set(r.item_id, { id: r.item_id, name: r.item_name, station: r.station, values: [] });
      }
      byItem.get(r.item_id).values.push(ps);
      if (!byStation.has(r.station)) {
        byStation.set(r.station, { station: r.station, values: [] });
      }
      byStation.get(r.station).values.push(ps);
      const unitKey = r.unit_id || `legacy:${r.station}`;
      if (!byUnit.has(unitKey)) {
        byUnit.set(unitKey, {
          id: r.unit_id || null,
          name: r.unit_name || r.station,
          name_en: r.unit_name_en || null,
          station: r.station,
          values: [],
        });
      }
      byUnit.get(unitKey).values.push(ps);
    }

    const prepTargetSec = prepTarget * 60;
    const items = Array.from(byItem.values())
      .map((b) => {
        const s = summarize(b.values, prepTargetSec);
        return {
          id: b.id,
          name: b.name,
          station: b.station,
          orders_count: s.count,
          avg_seconds: s.avg_seconds,
          median_seconds: s.median_seconds,
          p90_seconds: s.p90_seconds,
          within_target: s.within_target,
          compliance_pct: s.compliance_pct,
        };
      })
      .sort((a, b) => (b.avg_seconds || 0) - (a.avg_seconds || 0) || b.orders_count - a.orders_count);

    const stations = Array.from(byStation.values())
      .map((b) => {
        const s = summarize(b.values, prepTargetSec);
        return {
          station: b.station,
          orders_count: s.count,
          avg_seconds: s.avg_seconds,
          median_seconds: s.median_seconds,
          p90_seconds: s.p90_seconds,
          within_target: s.within_target,
          compliance_pct: s.compliance_pct,
        };
      })
      .sort((a, b) => (b.avg_seconds || 0) - (a.avg_seconds || 0));

    const units = Array.from(byUnit.values())
      .map((b) => {
        const s = summarize(b.values, prepTargetSec);
        return {
          id: b.id,
          name: b.name,
          name_en: b.name_en,
          station: b.station,
          orders_count: s.count,
          avg_seconds: s.avg_seconds,
          median_seconds: s.median_seconds,
          p90_seconds: s.p90_seconds,
          within_target: s.within_target,
          compliance_pct: s.compliance_pct,
        };
      })
      .sort((a, b) => (b.avg_seconds || 0) - (a.avg_seconds || 0));

    // Who on the line closed each line: the chef picks a line ready from the
    // KDS, and that click carries their staff id. Lines without a person stay
    // out of this table so an unknown cook does not hide a slow one.
    const chefsRes = await pool.query(
      `WITH ready_events AS (
         SELECT l.changed_by, l.order_item_id, MIN(l.created_at) AS ready_at
           FROM order_item_status_log l
           JOIN orders o ON o.id = l.order_id
          WHERE l.restaurant_id = $1 AND l.to_status = 'ready'
            AND (o.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
            AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
          GROUP BY l.changed_by, l.order_item_id
       )
       SELECT e.changed_by AS staff_id, st.name AS name,
              COUNT(*)::int AS lines,
              COALESCE(AVG(GREATEST(0, EXTRACT(EPOCH FROM (e.ready_at - oi.preparing_at)))), 0)::int AS avg_prep_seconds
         FROM ready_events e
         JOIN order_items oi ON oi.id = e.order_item_id
         LEFT JOIN staff st ON st.id = e.changed_by
        WHERE e.changed_by IS NOT NULL AND oi.preparing_at IS NOT NULL
          AND oi.status <> 'cancelled'
        GROUP BY e.changed_by, st.name
        ORDER BY avg_prep_seconds DESC`,
      [req.restaurant_id, from, to, branch.branchId]
    );

    res.json({ from, to, target_min: prepTarget, items, stations, units, chefs: chefsRes.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

// Cancellations: every cancelled line, grouped by reason, production unit and
// the staff member who cancelled it. The reason label comes from the current
// reason list, and a line cancelled without a code still counts as
// "unspecified" so the totals stay complete.
async function cancellations(req, res) {
  const { from, to } = reportRange(req);
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  try {
    const result = await pool.query(
      `SELECT oi.cancel_reason_code AS code,
              cr.name AS reason_name, cr.name_en AS reason_name_en,
              oi.production_unit_id AS unit_id,
              pu.name AS unit_name, pu.name_en AS unit_name_en,
              pu.station_kind AS station,
              oi.cancelled_by AS staff_id,
              st.name AS staff_name,
              COUNT(*)::int AS lines,
              COALESCE(SUM(oi.qty), 0) AS qty,
              COALESCE(SUM(oi.line_total), 0) AS value
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         LEFT JOIN cancel_reasons cr
           ON cr.restaurant_id = oi.restaurant_id
          AND lower(cr.code) = lower(oi.cancel_reason_code)
         LEFT JOIN production_units pu ON pu.id = oi.production_unit_id
         LEFT JOIN staff st ON st.id = oi.cancelled_by
        WHERE oi.restaurant_id = $1 AND oi.status = 'cancelled'
          AND (COALESCE(oi.cancelled_at, o.created_at) AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
          AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
        GROUP BY oi.cancel_reason_code, cr.name, cr.name_en,
                 oi.production_unit_id, pu.name, pu.name_en, pu.station_kind,
                 oi.cancelled_by, st.name`,
      [req.restaurant_id, from, to, branch.branchId]
    );

    const emptyBucket = () => ({ lines: 0, qty: 0, value: 0 });
    const addTo = (map, key, init, row) => {
      if (!map.has(key)) map.set(key, { ...init, ...emptyBucket() });
      const b = map.get(key);
      b.lines += Number(row.lines || 0);
      b.qty += Number(row.qty || 0);
      b.value += Number(row.value || 0);
    };

    const byReason = new Map();
    const byUnit = new Map();
    const byStaff = new Map();
    const summary = emptyBucket();

    for (const row of result.rows) {
      const lines = Number(row.lines || 0);
      const qty = Number(row.qty || 0);
      const value = Number(row.value || 0);
      summary.lines += lines;
      summary.qty += qty;
      summary.value += value;

      const code = row.code || null;
      addTo(byReason, code || "__none__", {
        code,
        name: row.reason_name || null,
        name_en: row.reason_name_en || null,
      }, row);
      addTo(byUnit, row.unit_id || "__none__", {
        unit_id: row.unit_id || null,
        name: row.unit_name || null,
        name_en: row.unit_name_en || null,
        station: row.station || null,
      }, row);
      addTo(byStaff, row.staff_id || "__none__", {
        staff_id: row.staff_id || null,
        name: row.staff_name || null,
      }, row);
    }

    const finish = (map, order) =>
      Array.from(map.values())
        .map((b) => ({
          ...b,
          qty: Math.round(b.qty * 100) / 100,
          value: Math.round(b.value * 100) / 100,
        }))
        .sort(order);

    res.json({
      from,
      to,
      summary: {
        lines: summary.lines,
        qty: Math.round(summary.qty * 100) / 100,
        value: Math.round(summary.value * 100) / 100,
      },
      by_reason: finish(byReason, (a, b) => b.lines - a.lines),
      by_unit: finish(byUnit, (a, b) => b.lines - a.lines),
      by_staff: finish(byStaff, (a, b) => b.lines - a.lines),
    });
  } catch (err) {
    handleError(res, err, req);
  }
}

// Recall report. A recall is an item status event with source kds_recall, so a
// line recalled twice is counted twice. The waste side counts cancelled lines
// whose stock was actually thrown away, which gives the remake-to-waste ratio.
async function buildRecalls(restaurantId, from, to, branchId) {
  const events = await pool.query(
    `SELECT l.reason_code AS code,
            cr.name AS reason_name, cr.name_en AS reason_name_en,
            oi.production_unit_id AS unit_id,
            pu.name AS unit_name, pu.name_en AS unit_name_en,
            pu.station_kind AS station,
            l.changed_by AS staff_id, st.name AS staff_name,
            COALESCE(mi.name, oi.name_snapshot) AS item_name,
            oi.qty, oi.line_total
       FROM order_item_status_log l
       JOIN order_items oi ON oi.id = l.order_item_id
       JOIN orders o ON o.id = l.order_id
       LEFT JOIN cancel_reasons cr
         ON cr.restaurant_id = l.restaurant_id
        AND lower(cr.code) = lower(l.reason_code)
       LEFT JOIN production_units pu ON pu.id = oi.production_unit_id
       LEFT JOIN menu_items mi ON mi.id = oi.menu_item_id
       LEFT JOIN staff st ON st.id = l.changed_by
      WHERE l.restaurant_id = $1 AND l.source = 'kds_recall'
        AND (l.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
        AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)`,
    [restaurantId, from, to, branchId]
  );

  const orderRecallRes = await pool.query(
    `SELECT COUNT(*)::int AS c
       FROM order_status_log l
       JOIN orders o ON o.id = l.order_id
      WHERE l.restaurant_id = $1 AND l.source = 'kds_recall' AND l.to_status = 'preparing'
        AND (l.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
        AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)`,
    [restaurantId, from, to, branchId]
  );

  const wasteRes = await pool.query(
    `SELECT COUNT(*)::int AS c
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
      WHERE oi.restaurant_id = $1 AND oi.status = 'cancelled'
        AND EXISTS (
          SELECT 1 FROM inventory_transactions t
           WHERE t.restaurant_id = $1
             AND t.idempotency_key LIKE 'item_cancel:' || oi.id || ':waste%')
        AND (COALESCE(oi.cancelled_at, o.created_at) AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
        AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)`,
    [restaurantId, from, to, branchId]
  );

  const bucket = () => ({ lines: 0, qty: 0, value: 0 });
  const byReason = new Map();
  const byUnit = new Map();
  const byStaff = new Map();
  const byItem = new Map();
  const summary = bucket();
  const add = (map, key, init, row) => {
    if (!map.has(key)) map.set(key, { ...init, ...bucket() });
    const b = map.get(key);
    b.lines += 1;
    b.qty += Number(row.qty || 0);
    b.value += Number(row.line_total || 0);
  };

  for (const row of events.rows) {
    summary.lines += 1;
    summary.qty += Number(row.qty || 0);
    summary.value += Number(row.line_total || 0);
    add(byReason, row.code || "__none__", {
      code: row.code || null,
      name: row.reason_name || null,
      name_en: row.reason_name_en || null,
    }, row);
    add(byUnit, row.unit_id || "__none__", {
      unit_id: row.unit_id || null,
      name: row.unit_name || null,
      name_en: row.unit_name_en || null,
      station: row.station || null,
    }, row);
    add(byStaff, row.staff_id || "__none__", {
      staff_id: row.staff_id || null,
      name: row.staff_name || null,
    }, row);
    add(byItem, row.item_name || "__none__", { name: row.item_name || null }, row);
  }

  const finish = (map) =>
    Array.from(map.values())
      .map((b) => ({ ...b, qty: Math.round(b.qty * 100) / 100, value: Math.round(b.value * 100) / 100 }))
      .sort((a, b) => b.lines - a.lines);

  const wasteLines = Number(wasteRes.rows[0].c || 0);
  const remakeBase = summary.lines + wasteLines;
  return {
    summary: {
      lines: summary.lines,
      qty: Math.round(summary.qty * 100) / 100,
      value: Math.round(summary.value * 100) / 100,
      order_recalls: Number(orderRecallRes.rows[0].c || 0),
      waste_lines: wasteLines,
      remake_pct: remakeBase > 0 ? Math.round((summary.lines / remakeBase) * 1000) / 10 : null,
    },
    by_reason: finish(byReason),
    by_unit: finish(byUnit),
    by_staff: finish(byStaff),
    by_item: finish(byItem).slice(0, 25),
  };
}

async function recalls(req, res) {
  const { from, to } = reportRange(req);
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  try {
    const data = await buildRecalls(req.restaurant_id, from, to, branch.branchId);
    res.json({ from, to, ...data });
  } catch (err) {
    handleError(res, err, req);
  }
}

// Flat rows for the email schedules and for the CSV/PDF export. Keeping one
// place for these queries means a scheduled report and a downloaded one never
// disagree.
async function reportFlatRows(restaurantId, report, from, to, branchId) {
  if (report === "recalls") {
    const data = await buildRecalls(restaurantId, from, to, branchId);
    const rows = [];
    for (const group of [
      ["reason", data.by_reason],
      ["unit", data.by_unit],
      ["staff", data.by_staff],
      ["item", data.by_item],
    ]) {
      for (const row of group[1]) {
        rows.push({
          grouping: group[0],
          name: row.name || row.name_en || "—",
          lines: row.lines,
          qty: row.qty,
          value: row.value,
        });
      }
    }
    return { columns: ["grouping", "name", "lines", "qty", "value"], rows };
  }
  if (report === "cancellations") {
    const result = await pool.query(
      `WITH base AS (
         SELECT oi.cancel_reason_code AS code,
                cr.name AS reason_name, cr.name_en AS reason_name_en,
                oi.production_unit_id AS unit_id,
                pu.name AS unit_name, pu.name_en AS unit_name_en,
                oi.cancelled_by AS staff_id, st.name AS staff_name,
                oi.qty, oi.line_total
           FROM order_items oi
           JOIN orders o ON o.id = oi.order_id
           LEFT JOIN cancel_reasons cr
             ON cr.restaurant_id = oi.restaurant_id
            AND lower(cr.code) = lower(oi.cancel_reason_code)
           LEFT JOIN production_units pu ON pu.id = oi.production_unit_id
           LEFT JOIN staff st ON st.id = oi.cancelled_by
          WHERE oi.restaurant_id = $1 AND oi.status = 'cancelled'
            AND (COALESCE(oi.cancelled_at, o.created_at) AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
            AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
       )
       SELECT 'reason' AS grouping,
              COALESCE(reason_name, reason_name_en, code, '—') AS name,
              COUNT(*)::int AS lines, COALESCE(SUM(qty), 0) AS qty, COALESCE(SUM(line_total), 0) AS value
         FROM base GROUP BY code, reason_name, reason_name_en
       UNION ALL
       SELECT 'unit', COALESCE(unit_name, unit_name_en, '—'),
              COUNT(*)::int, COALESCE(SUM(qty), 0), COALESCE(SUM(line_total), 0)
         FROM base GROUP BY unit_id, unit_name, unit_name_en
       UNION ALL
       SELECT 'staff', COALESCE(staff_name, '—'),
              COUNT(*)::int, COALESCE(SUM(qty), 0), COALESCE(SUM(line_total), 0)
         FROM base GROUP BY staff_id, staff_name
       ORDER BY grouping, lines DESC`,
      [restaurantId, from, to, branchId]
    );
    return { columns: ["grouping", "name", "lines", "qty", "value"], rows: result.rows };
  }
  if (report === "kitchen-performance") {
    const result = await pool.query(
      `WITH firsts AS (
         SELECT o.id,
                MIN(l.created_at) FILTER (WHERE l.to_status = 'confirmed') AS confirmed_at,
                MIN(l.created_at) FILTER (WHERE l.to_status = 'ready') AS ready_at,
                o.created_at
           FROM orders o
           LEFT JOIN order_status_log l ON l.order_id = o.id
          WHERE o.restaurant_id = $1 AND o.status <> 'cancelled'
            AND (o.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
            AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
          GROUP BY o.id, o.created_at
       ),
       timed AS (
         SELECT id,
                CASE WHEN ready_at IS NOT NULL THEN
                  GREATEST(0, EXTRACT(EPOCH FROM (ready_at - COALESCE(confirmed_at, created_at))))
                END AS prep_seconds
           FROM firsts
       )
       SELECT mi.name AS item, COALESCE(c.station, 'kitchen') AS station,
              COUNT(*)::int AS orders,
              COALESCE(AVG(t.prep_seconds), 0)::int AS avg_prep_seconds
         FROM timed t
         JOIN order_items oi ON oi.order_id = t.id
         JOIN menu_items mi ON mi.id = oi.menu_item_id
         LEFT JOIN categories c ON c.id = mi.category_id
        WHERE t.prep_seconds IS NOT NULL
        GROUP BY mi.name, COALESCE(c.station, 'kitchen')
        ORDER BY avg_prep_seconds DESC`,
      [restaurantId, from, to, branchId]
    );
    return { columns: ["item", "station", "orders", "avg_prep_seconds"], rows: result.rows };
  }
  if (report === "sla") {
    const rows = (await slaRows(restaurantId, from, to, branchId)).filter(
      (r) => r.total_seconds !== null
    );
    return {
      columns: ["id", "order_type", "day", "confirm_seconds", "prep_seconds", "total_seconds"],
      rows,
    };
  }
  throw new Error("unknown report");
}

// Accounting ledger: money in (payments) and money out (refunds, cash
// movements) plus opening cash per shift, with a running balance.
async function ledger(req, res) {
  const { from, to } = reportRange(req);
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  const limit = Math.min(2000, Math.max(1, parseInt(req.query.limit, 10) || 500));
  const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
  try {
    const result = await pool.query(
      `WITH pay AS (
         SELECT p.id, p.created_at, 'payment'::text AS entry_type,
                o.order_number::text AS reference,
                p.method AS method,
                p.amount AS amount,
                o.branch_id AS branch_id,
                p.shift_id AS shift_id,
                COALESCE(s.name, '') AS staff_name,
                COALESCE(p.reference, '') AS notes
           FROM payments p
           JOIN orders o ON o.id = p.order_id
           LEFT JOIN staff s ON s.id = p.received_by
          WHERE p.restaurant_id = $1
            AND (p.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
            AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
       ),
       ref AS (
         SELECT r.id, COALESCE(r.approved_at, r.created_at) AS created_at,
                'refund'::text AS entry_type,
                o.order_number::text AS reference,
                r.refund_method AS method,
                (-r.amount) AS amount,
                o.branch_id AS branch_id,
                r.shift_id AS shift_id,
                COALESCE(sa.name, sr.name, '') AS staff_name,
                COALESCE(r.notes, r.reason_code) AS notes
           FROM refunds r
           JOIN orders o ON o.id = r.order_id
           LEFT JOIN staff sa ON sa.id = r.approved_by
           LEFT JOIN staff sr ON sr.id = r.requested_by
          WHERE r.restaurant_id = $1 AND r.status = 'approved'
            AND (COALESCE(r.approved_at, r.created_at) AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
            AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
       ),
       cm AS (
         SELECT cm.id, cm.created_at, 'cash_movement'::text AS entry_type,
                cm.reason_code AS reference,
                cm.kind AS method,
                (-cm.amount) AS amount,
                st.staff_branch AS branch_id,
                cm.shift_id AS shift_id,
                COALESCE(s.name, '') AS staff_name,
                COALESCE(cm.notes, cm.reason_code) AS notes
           FROM cash_movements cm
           LEFT JOIN shifts sh ON sh.id = cm.shift_id
           LEFT JOIN staff s ON s.id = cm.created_by
           LEFT JOIN (SELECT id, branch_id AS staff_branch FROM staff) st ON st.id = sh.staff_id
          WHERE cm.restaurant_id = $1
            AND (cm.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
            AND ($4::uuid IS NULL OR st.staff_branch = $4::uuid)
       ),
       oc AS (
         SELECT sh.id, sh.opened_at AS created_at, 'opening_cash'::text AS entry_type,
                sh.id::text AS reference,
                'cash'::text AS method,
                sh.opening_cash AS amount,
                st.staff_branch AS branch_id,
                sh.id AS shift_id,
                COALESCE(s.name, '') AS staff_name,
                'opening cash' AS notes
           FROM shifts sh
           LEFT JOIN staff s ON s.id = sh.staff_id
           LEFT JOIN (SELECT id, branch_id AS staff_branch FROM staff) st ON st.id = sh.staff_id
          WHERE sh.restaurant_id = $1
            AND (sh.opened_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
            AND ($4::uuid IS NULL OR st.staff_branch = $4::uuid)
       ),
       all_entries AS (
         SELECT * FROM pay
         UNION ALL SELECT * FROM ref
         UNION ALL SELECT * FROM cm
         UNION ALL SELECT * FROM oc
       ),
       numbered AS (
         SELECT ae.*,
                ROW_NUMBER() OVER (ORDER BY ae.created_at ASC, ae.id ASC) AS rn,
                COALESCE(SUM(ae.amount) OVER (ORDER BY ae.created_at ASC, ae.id ASC
                  ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS prior_balance,
                COUNT(*) OVER () AS total_count
           FROM all_entries ae
       )
       SELECT * FROM numbered
        WHERE rn > $5 AND rn <= ($5 + $6)
        ORDER BY rn ASC`,
      [req.restaurant_id, from, to, branch.branchId, offset, limit]
    );

    // Running balance continues from the sum of all entries before this page,
    // so paginated pages keep a correct cumulative balance.
    // On a non-empty page the first row already carries the window values.
    // On an empty page (offset beyond the data) the first row is missing, so
    // fetch the metadata separately to keep total_count and opening_balance
    // correct instead of silently returning zero.
    let openingBalance;
    let totalCount;
    if (result.rows.length > 0) {
      openingBalance = Number(result.rows[0].prior_balance || 0);
      totalCount = Number(result.rows[0].total_count || 0);
    } else {
      const meta = await pool.query(
        `WITH          pay AS (
           SELECT p.id, p.created_at, p.amount, o.branch_id AS branch_id
             FROM payments p JOIN orders o ON o.id = p.order_id
            WHERE p.restaurant_id = $1
              AND (p.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
              AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
         ),
         ref AS (
           SELECT r.id, COALESCE(r.approved_at, r.created_at) AS created_at, (-r.amount) AS amount, o.branch_id AS branch_id
             FROM refunds r JOIN orders o ON o.id = r.order_id
            WHERE r.restaurant_id = $1 AND r.status = 'approved'
              AND (COALESCE(r.approved_at, r.created_at) AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
              AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
         ),
         cm AS (
           SELECT cm.id, cm.created_at, (-cm.amount) AS amount, st.staff_branch AS branch_id
             FROM cash_movements cm
             LEFT JOIN shifts sh ON sh.id = cm.shift_id
             LEFT JOIN (SELECT id, branch_id AS staff_branch FROM staff) st ON st.id = sh.staff_id
            WHERE cm.restaurant_id = $1
              AND (cm.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
              AND ($4::uuid IS NULL OR st.staff_branch = $4::uuid)
         ),
         oc AS (
           SELECT sh.id, sh.opened_at AS created_at, sh.opening_cash AS amount, st.staff_branch AS branch_id
             FROM shifts sh
             LEFT JOIN (SELECT id, branch_id AS staff_branch FROM staff) st ON st.id = sh.staff_id
            WHERE sh.restaurant_id = $1
              AND (sh.opened_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
              AND ($4::uuid IS NULL OR st.staff_branch = $4::uuid)
         ),
         all_entries AS (
           SELECT id, created_at, amount, branch_id FROM pay
           UNION ALL SELECT id, created_at, amount, branch_id FROM ref
           UNION ALL SELECT id, created_at, amount, branch_id FROM cm
           UNION ALL SELECT id, created_at, amount, branch_id FROM oc
         ),
         numbered AS (
           SELECT amount,
                  ROW_NUMBER() OVER (ORDER BY created_at ASC, id ASC) AS rn
             FROM all_entries
         )
         SELECT COUNT(*)::int AS total_count,
                COALESCE(SUM(amount) FILTER (WHERE rn <= $5), 0) AS opening_balance
           FROM numbered`,
        [req.restaurant_id, from, to, branch.branchId, offset]
      );
      totalCount = Number(meta.rows[0].total_count || 0);
      openingBalance = Number(meta.rows[0].opening_balance || 0);
    }
    let balance = openingBalance;
    const entries = result.rows.map((r) => {
      balance += Number(r.amount || 0);
      return {
        id: r.id,
        created_at: r.created_at,
        entry_type: r.entry_type,
        reference: r.reference,
        method: r.method,
        amount: Number(r.amount),
        branch_id: r.branch_id,
        shift_id: r.shift_id,
        staff_name: r.staff_name,
        notes: r.notes,
        balance: Math.round(balance * 100) / 100,
      };
    });

    res.json({
      from,
      to,
      entries,
      total: entries.length,
      total_count: totalCount,
      offset,
      limit,
      has_more: offset + entries.length < totalCount,
      opening_balance: Math.round(openingBalance * 100) / 100,
      balance: Math.round(balance * 100) / 100,
    });
  } catch (err) {
    handleError(res, err, req);
  }
}

module.exports = { kpis, sales, topItems, paymentBreakdown, hourly, orderTypes, reconciliation, byBranch, exportReport, menuEngineering, sla, kitchenPerformance, cancellations, recalls, ledger, periodRange, toCsv, reportFlatRows };
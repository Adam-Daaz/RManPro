"use strict";

const { handleError } = require("../lib/http-error");

const { pool } = require("../db/pool");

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
const REPORT_TIME_ZONE = process.env.REPORT_TIME_ZONE || "Asia/Riyadh";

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

async function kpis(req, res) {
  const { period = "today" } = req.query;
  const { from, to } = periodRange(period);
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  try {
    // "revenue" is net cash truth: collected payments minus approved refunds.
    // "invoiced" is the order total, which may include unpaid orders.
    const revenueResult = await pool.query(
      `SELECT
         (SELECT COALESCE(SUM(grand_total), 0) FROM orders
           WHERE restaurant_id = $1 AND status <> 'cancelled'
             AND (created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $2::date AND $3::date
             AND ($4::uuid IS NULL OR branch_id = $4::uuid)) AS invoiced,
         (SELECT COUNT(*) FROM orders
           WHERE restaurant_id = $1 AND status <> 'cancelled'
             AND (created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $2::date AND $3::date
             AND ($4::uuid IS NULL OR branch_id = $4::uuid))::int AS orders_count,
         (SELECT COALESCE(SUM(amount), 0) FROM payments
           WHERE restaurant_id = $1
             AND (created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $2::date AND $3::date
             AND ($4::uuid IS NULL OR EXISTS (
               SELECT 1 FROM orders o WHERE o.id = payments.order_id AND o.branch_id = $4::uuid))) AS collected,
         (SELECT COALESCE(SUM(amount), 0) FROM refunds
           WHERE restaurant_id = $1 AND status = 'approved'
             AND (created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $2::date AND $3::date
             AND ($4::uuid IS NULL OR EXISTS (
               SELECT 1 FROM orders o WHERE o.id = refunds.order_id AND o.branch_id = $4::uuid))) AS refunded`,
      [req.restaurant_id, from, to, branch.branchId]
    );
    const newCustomersResult = await pool.query(
      `SELECT COUNT(*)::int AS c FROM customers
        WHERE restaurant_id = $1 AND (created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $2::date AND $3::date`,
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
          AND (o.created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $2::date AND $3::date
          AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)`,
      [req.restaurant_id, from, to, branch.branchId]
    );
    const r = revenueResult.rows[0];
    const invoiced = Number(r.invoiced);
    const collected = Number(r.collected);
    const refunded = Number(r.refunded);
    res.json({
      period,
      from,
      to,
      kpis: {
        revenue: collected - refunded,
        invoiced,
        collected,
        refunded,
        orders_count: r.orders_count,
        avg_order: r.orders_count > 0 ? invoiced / r.orders_count : 0,
        new_customers: newCustomersResult.rows[0].c,
        gross_profit: Number(profitResult.rows[0].gross_profit),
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
            AND (created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $2::date AND $3::date
            AND ($5::uuid IS NULL OR branch_id = $5::uuid)
          GROUP BY 1
         UNION ALL
         SELECT date_trunc($4, created_at)::date, 0, 0, SUM(amount), 0
           FROM payments
          WHERE restaurant_id = $1
            AND (created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $2::date AND $3::date
            AND ($5::uuid IS NULL OR EXISTS (
              SELECT 1 FROM orders o WHERE o.id = payments.order_id AND o.branch_id = $5::uuid))
          GROUP BY 1
         UNION ALL
         SELECT date_trunc($4, created_at)::date, 0, 0, 0, SUM(amount)
           FROM refunds
          WHERE restaurant_id = $1 AND status = 'approved'
            AND (created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $2::date AND $3::date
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
          AND (o.created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $4::date AND $5::date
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
             AND (created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $3::date AND $4::date
             AND ($2::uuid IS NULL OR EXISTS (
               SELECT 1 FROM orders o WHERE o.id = payments.order_id AND o.branch_id = $2::uuid))
         UNION ALL
         SELECT refund_method AS method, 0::numeric, amount, 0
           FROM refunds WHERE restaurant_id = $1 AND status = 'approved'
             AND (created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $3::date AND $4::date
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
    const result = await pool.query(
      `SELECT EXTRACT(HOUR FROM created_at)::int AS hour, COUNT(*)::int AS orders_count
         FROM orders
        WHERE restaurant_id = $1 AND created_at::date = $2::date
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
          AND (created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $3::date AND $4::date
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
             AND (created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $2::date AND $3::date
             AND ($4::uuid IS NULL OR branch_id = $4::uuid)) AS invoiced,
         (SELECT COALESCE(SUM(amount),0) FROM payments
           WHERE restaurant_id=$1
             AND (created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $2::date AND $3::date
             AND ($4::uuid IS NULL OR EXISTS (
               SELECT 1 FROM orders o WHERE o.id = payments.order_id AND o.branch_id = $4::uuid))) AS collected,
         (SELECT COALESCE(SUM(amount),0) FROM refunds
           WHERE restaurant_id=$1 AND status='approved'
             AND (created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $2::date AND $3::date
             AND ($4::uuid IS NULL OR EXISTS (
               SELECT 1 FROM orders o WHERE o.id = refunds.order_id AND o.branch_id = $4::uuid))) AS refunded`,
      [req.restaurant_id, f, t, branch.branchId]
    );
    const byMethodRes = await pool.query(
      `SELECT method, COALESCE(SUM(amount),0) AS collected
         FROM payments
        WHERE restaurant_id=$1 AND (created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $2::date AND $3::date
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
             AND (created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $2::date AND $3::date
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
            AND (o.created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $2::date AND $3::date
            AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
          GROUP BY mi.name ORDER BY qty_sold DESC`,
        [req.restaurant_id, from, to, branch.branchId]
      );
      columns = ["name", "qty_sold", "revenue"];
      rows = result.rows;
    } else if (report === "payment-breakdown") {
      const result = await pool.query(
        `SELECT method, COUNT(*)::int AS count, COALESCE(SUM(amount),0) AS total
           FROM payments WHERE restaurant_id = $1 AND (created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $2::date AND $3::date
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
             AND (created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $2::date AND $3::date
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
          WHERE o.restaurant_id = $1 AND (o.created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $2::date AND $3::date
            AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
          ORDER BY o.created_at DESC`,
        [req.restaurant_id, from, to, branch.branchId]
      );
      columns = ["id", "order_type", "status", "payment_status", "grand_total", "created_at", "customer_name"];
      rows = result.rows;
    } else if (report === "sla") {
      const result = await pool.query(
        `WITH firsts AS (
           SELECT o.id, o.order_type, o.created_at,
                  MIN(l.created_at) FILTER (WHERE l.to_status = 'confirmed') AS confirmed_at,
                  MIN(l.created_at) FILTER (WHERE l.to_status = 'ready') AS ready_at,
                  MIN(l.created_at) FILTER (WHERE l.to_status = 'served') AS served_at
             FROM orders o
             LEFT JOIN order_status_log l ON l.order_id = o.id
            WHERE o.restaurant_id = $1 AND o.status <> 'cancelled'
              AND (o.created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $2::date AND $3::date
              AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
            GROUP BY o.id, o.order_type, o.created_at
         )
         SELECT id, order_type,
                (created_at AT TIME ZONE 'Asia/Riyadh')::date AS day,
                ROUND(GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(confirmed_at, created_at) - created_at))))::int AS confirm_seconds,
                ROUND(GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(ready_at, served_at) - COALESCE(confirmed_at, created_at)))))::int AS prep_seconds,
                ROUND(GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(served_at, ready_at) - created_at))))::int AS total_seconds
           FROM firsts
          WHERE COALESCE(served_at, ready_at) IS NOT NULL
          ORDER BY created_at`,
        [req.restaurant_id, from, to, branch.branchId]
      );
      columns = ["id", "order_type", "day", "confirm_seconds", "prep_seconds", "total_seconds"];
      rows = result.rows;
    } else {
      return res.status(400).json({ error: { code: "validation_error", message: "unknown report" } });
    }
    if (format === "pdf") {
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      const PDFDocument = require("pdfkit");
      const doc = new PDFDocument({ margin: 40, size: "A4" });
      doc.pipe(res);
      doc.fontSize(14).text(`RMan Report: ${report}`);
      doc.fontSize(9).text(`From ${from} to ${to}`);
      doc.moveDown(1);
      const colWidth = 515 / Math.max(1, columns.length);
      let y = doc.y;
      doc.font("Helvetica-Bold").fontSize(9);
      columns.forEach((c, i) => doc.text(String(c), 40 + i * colWidth, y, { width: colWidth }));
      y += 14;
      doc.font("Helvetica").fontSize(8);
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
          AND (o.created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $2::date AND $3::date
          AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
        GROUP BY mi.id, mi.name, mi.price, v.ingredient_cost, mi.cost, mi.waste_rate_pct, mi.extra_labor, mi.extra_overhead`,
      [req.restaurant_id, from, to, branch.branchId]
    );

    const rows = result.rows.map((r) => {
      const waste = Number(r.waste_rate_pct || 0);
      const base = Number(r.base_cost || 0);
      const extras = Number(r.extras || 0);
      const foodCostPerUnit = base * (1 + waste / 100) + extras;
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
  const mid = Math.floor(list.length / 2);
  const median = list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
  // Nearest-rank p90: the worst value that still sits inside the top 10%.
  const p90 = list[Math.max(0, Math.ceil(0.9 * list.length) - 1)];
  const within = list.filter((v) => v <= targetSeconds).length;
  return {
    count: list.length,
    avg_seconds: Math.round(sum / list.length),
    median_seconds: Math.round(median),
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

async function sla(req, res) {
  const timings = slaTimings(req, res);
  if (!timings.ok) return;
  const { from, to } = reportRange(req);
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  try {
    const result = await pool.query(
      `WITH firsts AS (
         SELECT o.id, o.order_type, o.created_at,
                MIN(l.created_at) FILTER (WHERE l.to_status = 'confirmed') AS confirmed_at,
                MIN(l.created_at) FILTER (WHERE l.to_status = 'ready') AS ready_at,
                MIN(l.created_at) FILTER (WHERE l.to_status = 'served') AS served_at
           FROM orders o
           LEFT JOIN order_status_log l ON l.order_id = o.id
          WHERE o.restaurant_id = $1 AND o.status <> 'cancelled'
            AND (o.created_at AT TIME ZONE 'Asia/Riyadh')::date BETWEEN $2::date AND $3::date
            AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
          GROUP BY o.id, o.order_type, o.created_at
       ), timed AS (
         SELECT id, order_type, created_at,
                EXTRACT(EPOCH FROM (COALESCE(confirmed_at, created_at) - created_at))::numeric AS confirm_seconds,
                CASE WHEN COALESCE(ready_at, served_at) IS NOT NULL THEN
                  EXTRACT(EPOCH FROM (COALESCE(ready_at, served_at) - COALESCE(confirmed_at, created_at)))::numeric
                END AS prep_seconds,
                CASE WHEN served_at IS NOT NULL THEN
                  EXTRACT(EPOCH FROM (served_at - COALESCE(ready_at, confirmed_at, created_at)))::numeric
                END AS serve_seconds,
                CASE WHEN COALESCE(served_at, ready_at) IS NOT NULL THEN
                  EXTRACT(EPOCH FROM (COALESCE(served_at, ready_at) - created_at))::numeric
                END AS total_seconds,
                (created_at AT TIME ZONE 'Asia/Riyadh')::date AS day
           FROM firsts
       )
       SELECT id, order_type, day,
              GREATEST(0, COALESCE(confirm_seconds, 0)) AS confirm_seconds,
              CASE WHEN prep_seconds IS NULL THEN NULL ELSE GREATEST(0, prep_seconds) END AS prep_seconds,
              CASE WHEN serve_seconds IS NULL THEN NULL ELSE GREATEST(0, serve_seconds) END AS serve_seconds,
              CASE WHEN total_seconds IS NULL THEN NULL ELSE GREATEST(0, total_seconds) END AS total_seconds
         FROM timed
        ORDER BY created_at`,
      [req.restaurant_id, from, to, branch.branchId]
    );
    const rows = result.rows;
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
      const key = String(r.day).slice(0, 10);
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

module.exports = { kpis, sales, topItems, paymentBreakdown, hourly, orderTypes, reconciliation, byBranch, exportReport, menuEngineering, sla, periodRange, toCsv };
"use strict";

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

function periodRange(period) {
  // exported below
  const now = new Date();
  if (period === "week") {
    const from = new Date(now);
    from.setDate(now.getDate() - 7);
    return { from: from.toISOString().slice(0, 10), to: now.toISOString().slice(0, 10) };
  }
  if (period === "month") {
    const from = new Date(now.getFullYear(), now.getMonth(), 1);
    return { from: from.toISOString().slice(0, 10), to: now.toISOString().slice(0, 10) };
  }
  return { from: now.toISOString().slice(0, 10), to: now.toISOString().slice(0, 10) };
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
             AND created_at::date BETWEEN $2::date AND $3::date
             AND ($4::uuid IS NULL OR branch_id = $4::uuid)) AS invoiced,
         (SELECT COUNT(*) FROM orders
           WHERE restaurant_id = $1 AND status <> 'cancelled'
             AND created_at::date BETWEEN $2::date AND $3::date
             AND ($4::uuid IS NULL OR branch_id = $4::uuid))::int AS orders_count,
         (SELECT COALESCE(SUM(amount), 0) FROM payments
           WHERE restaurant_id = $1
             AND created_at::date BETWEEN $2::date AND $3::date
             AND ($4::uuid IS NULL OR EXISTS (
               SELECT 1 FROM orders o WHERE o.id = payments.order_id AND o.branch_id = $4::uuid))) AS collected,
         (SELECT COALESCE(SUM(amount), 0) FROM refunds
           WHERE restaurant_id = $1 AND status = 'approved'
             AND created_at::date BETWEEN $2::date AND $3::date
             AND ($4::uuid IS NULL OR EXISTS (
               SELECT 1 FROM orders o WHERE o.id = refunds.order_id AND o.branch_id = $4::uuid))) AS refunded`,
      [req.restaurant_id, from, to, branch.branchId]
    );
    const newCustomersResult = await pool.query(
      `SELECT COUNT(*)::int AS c FROM customers
        WHERE restaurant_id = $1 AND created_at::date BETWEEN $2::date AND $3::date`,
      [req.restaurant_id, from, to]
    );
    const profitResult = await pool.query(
      `SELECT COALESCE(SUM(oi.qty * (mi.price - COALESCE(mi.cost,0))), 0) AS gross_profit
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         JOIN menu_items mi ON mi.id = oi.menu_item_id
        WHERE o.restaurant_id = $1 AND o.status <> 'cancelled'
          AND o.created_at::date BETWEEN $2::date AND $3::date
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
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

async function sales(req, res) {
  const { from, to, group = "day" } = req.query;
  const f = from || new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const t = to || new Date().toISOString().slice(0, 10);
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
            AND created_at::date BETWEEN $2::date AND $3::date
            AND ($5::uuid IS NULL OR branch_id = $5::uuid)
          GROUP BY 1
         UNION ALL
         SELECT date_trunc($4, created_at)::date, 0, 0, SUM(amount), 0
           FROM payments
          WHERE restaurant_id = $1
            AND created_at::date BETWEEN $2::date AND $3::date
            AND ($5::uuid IS NULL OR EXISTS (
              SELECT 1 FROM orders o WHERE o.id = payments.order_id AND o.branch_id = $5::uuid))
          GROUP BY 1
         UNION ALL
         SELECT date_trunc($4, created_at)::date, 0, 0, 0, SUM(amount)
           FROM refunds
          WHERE restaurant_id = $1 AND status = 'approved'
            AND created_at::date BETWEEN $2::date AND $3::date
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
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

async function topItems(req, res) {
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));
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
          AND ($3::uuid IS NULL OR o.branch_id = $3::uuid)
        GROUP BY mi.id, mi.name
        ORDER BY qty_sold DESC
        LIMIT $2`,
      [req.restaurant_id, limit, branch.branchId]
    );
    res.json({ items: result.rows });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

async function paymentBreakdown(req, res) {
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  try {
    const result = await pool.query(
      `WITH flows AS (
         SELECT method, amount, 0::numeric AS refunded, 1 AS is_payment
           FROM payments WHERE restaurant_id = $1
             AND ($2::uuid IS NULL OR EXISTS (
               SELECT 1 FROM orders o WHERE o.id = payments.order_id AND o.branch_id = $2::uuid))
         UNION ALL
         SELECT refund_method AS method, 0::numeric, amount, 0
           FROM refunds WHERE restaurant_id = $1 AND status = 'approved'
             AND ($2::uuid IS NULL OR EXISTS (
               SELECT 1 FROM orders o WHERE o.id = refunds.order_id AND o.branch_id = $2::uuid))
       )
       SELECT method,
              SUM(is_payment)::int AS count,
              SUM(amount) AS gross,
              SUM(refunded) AS refunded,
              SUM(amount) - SUM(refunded) AS total
         FROM flows GROUP BY method ORDER BY total DESC`,
      [req.restaurant_id, branch.branchId]
    );
    res.json({ breakdown: result.rows });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

async function hourly(req, res) {
  const date = req.query.date || new Date().toISOString().slice(0, 10);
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
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

async function orderTypes(req, res) {
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  try {
    const result = await pool.query(
      `SELECT order_type, COUNT(*)::int AS count, COALESCE(SUM(grand_total), 0) AS revenue
         FROM orders
        WHERE restaurant_id = $1 AND status <> 'cancelled'
          AND ($2::uuid IS NULL OR branch_id = $2::uuid)
        GROUP BY order_type`,
      [req.restaurant_id, branch.branchId]
    );
    res.json({ types: result.rows });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

async function reconciliation(req, res) {
  const { from, to } = req.query;
  const f = from || new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const t = to || new Date().toISOString().slice(0, 10);
  try {
    const totalsRes = await pool.query(
      `SELECT
         (SELECT COALESCE(SUM(grand_total),0) FROM orders
           WHERE restaurant_id=$1 AND status <> 'cancelled'
             AND created_at::date BETWEEN $2::date AND $3::date) AS invoiced,
         (SELECT COALESCE(SUM(amount),0) FROM payments
           WHERE restaurant_id=$1
             AND created_at::date BETWEEN $2::date AND $3::date) AS collected,
         (SELECT COALESCE(SUM(amount),0) FROM refunds
           WHERE restaurant_id=$1 AND status='approved'
             AND created_at::date BETWEEN $2::date AND $3::date) AS refunded`,
      [req.restaurant_id, f, t]
    );
    const byMethodRes = await pool.query(
      `SELECT method, COALESCE(SUM(amount),0) AS collected
         FROM payments
        WHERE restaurant_id=$1 AND created_at::date BETWEEN $2::date AND $3::date
        GROUP BY method ORDER BY method`,
      [req.restaurant_id, f, t]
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
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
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
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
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
  const from = req.query.from || new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const to = req.query.to || new Date().toISOString().slice(0, 10);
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
             AND created_at::date BETWEEN $2::date AND $3::date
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
            AND ($3::uuid IS NULL OR o.branch_id = $3::uuid)
          GROUP BY mi.name ORDER BY qty_sold DESC`,
        [req.restaurant_id, from, to, branch.branchId]
      );
      columns = ["name", "qty_sold", "revenue"];
      rows = result.rows;
    } else if (report === "payment-breakdown") {
      const result = await pool.query(
        `SELECT method, COUNT(*)::int AS count, COALESCE(SUM(amount),0) AS total
           FROM payments WHERE restaurant_id = $1 AND created_at::date BETWEEN $2::date AND $3::date
           GROUP BY method ORDER BY total DESC`,
        [req.restaurant_id, from, to]
      );
      columns = ["method", "count", "total"];
      rows = result.rows;
    } else if (report === "reconciliation") {
      const result = await pool.query(
        `SELECT created_at::date AS date, COALESCE(SUM(grand_total),0) AS invoiced
           FROM orders WHERE restaurant_id = $1 AND status <> 'cancelled'
             AND created_at::date BETWEEN $2::date AND $3::date
           GROUP BY created_at::date ORDER BY created_at::date`,
        [req.restaurant_id, from, to]
      );
      columns = ["date", "invoiced"];
      rows = result.rows;
    } else if (report === "orders") {
      const result = await pool.query(
        `SELECT o.id, o.order_type, o.status, o.payment_status, o.grand_total, o.created_at,
                c.name AS customer_name
           FROM orders o LEFT JOIN customers c ON c.id = o.customer_id
          WHERE o.restaurant_id = $1 AND o.created_at::date BETWEEN $2::date AND $3::date
          ORDER BY o.created_at DESC`,
        [req.restaurant_id, from, to]
      );
      columns = ["id", "order_type", "status", "payment_status", "grand_total", "created_at", "customer_name"];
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
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

module.exports = { kpis, sales, topItems, paymentBreakdown, hourly, orderTypes, reconciliation, byBranch, exportReport, periodRange, toCsv };
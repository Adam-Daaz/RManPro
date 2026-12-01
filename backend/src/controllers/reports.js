"use strict";

const { pool } = require("../db/pool");

function periodRange(period) {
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
  try {
    const revenueResult = await pool.query(
      `SELECT COALESCE(SUM(grand_total), 0) AS revenue,
              COUNT(*)::int AS orders_count,
              COALESCE(AVG(grand_total), 0) AS avg_order
         FROM orders
        WHERE restaurant_id = $1 AND status <> 'cancelled'
          AND created_at::date BETWEEN $2::date AND $3::date`,
      [req.restaurant_id, from, to]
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
          AND o.created_at::date BETWEEN $2::date AND $3::date`,
      [req.restaurant_id, from, to]
    );
    const r = revenueResult.rows[0];
    res.json({
      period,
      from,
      to,
      kpis: {
        revenue: Number(r.revenue),
        orders_count: r.orders_count,
        avg_order: Number(r.avg_order),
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
  try {
    const result = await pool.query(
      `SELECT date_trunc($4, created_at)::date AS bucket,
              COUNT(*)::int AS orders_count,
              COALESCE(SUM(grand_total), 0) AS revenue
         FROM orders
        WHERE restaurant_id = $1 AND status <> 'cancelled'
          AND created_at::date BETWEEN $2::date AND $3::date
        GROUP BY bucket ORDER BY bucket`,
      [req.restaurant_id, f, t, trunc]
    );
    res.json({ from: f, to: t, group: trunc, series: result.rows });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

async function topItems(req, res) {
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));
  try {
    const result = await pool.query(
      `SELECT mi.id, mi.name, SUM(oi.qty)::int AS qty_sold,
              COALESCE(SUM(oi.line_total), 0) AS revenue
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         JOIN menu_items mi ON mi.id = oi.menu_item_id
        WHERE o.restaurant_id = $1 AND o.status <> 'cancelled'
        GROUP BY mi.id, mi.name
        ORDER BY qty_sold DESC
        LIMIT $2`,
      [req.restaurant_id, limit]
    );
    res.json({ items: result.rows });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

async function paymentBreakdown(req, res) {
  try {
    const result = await pool.query(
      `SELECT p.method, COUNT(*)::int AS count, COALESCE(SUM(p.amount), 0) AS total
         FROM payments p
         JOIN orders o ON o.id = p.order_id
        WHERE o.restaurant_id = $1
        GROUP BY p.method ORDER BY total DESC`,
      [req.restaurant_id]
    );
    res.json({ breakdown: result.rows });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

async function hourly(req, res) {
  const date = req.query.date || new Date().toISOString().slice(0, 10);
  try {
    const result = await pool.query(
      `SELECT EXTRACT(HOUR FROM created_at)::int AS hour, COUNT(*)::int AS orders_count
         FROM orders
        WHERE restaurant_id = $1 AND created_at::date = $2::date
        GROUP BY hour ORDER BY hour`,
      [req.restaurant_id, date]
    );
    res.json({ date, hourly: result.rows });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

async function orderTypes(req, res) {
  try {
    const result = await pool.query(
      `SELECT order_type, COUNT(*)::int AS count, COALESCE(SUM(grand_total), 0) AS revenue
         FROM orders
        WHERE restaurant_id = $1 AND status <> 'cancelled'
        GROUP BY order_type`,
      [req.restaurant_id]
    );
    res.json({ types: result.rows });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

module.exports = { kpis, sales, topItems, paymentBreakdown, hourly, orderTypes };
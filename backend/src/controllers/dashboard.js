"use strict";

const { pool } = require("../db/pool");

// بداية اليوم بتوقيت المطعم (restaurants.timezone) — كل أرقام "اليوم" تعتمد عليه.
const DAY_START = `(date_trunc('day', now() AT TIME ZONE r.timezone) AT TIME ZONE r.timezone)`;

/** GET /api/dashboard/overview — مؤشرات اليوم للمطعم الحالي. */
async function overview(req, res) {
  const rid = req.restaurant_id;

  const { rows: m } = await pool.query(
    `SELECT
       (SELECT COUNT(*) FROM orders o WHERE o.restaurant_id = r.id AND o.status <> 'cancelled' AND o.created_at >= ${DAY_START})::int AS orders_today,
       (SELECT COUNT(*) FROM orders o WHERE o.restaurant_id = r.id AND o.status IN ('pending','confirmed','preparing','ready','served'))::int AS open_orders,
       (SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.restaurant_id = r.id AND p.created_at >= ${DAY_START}) AS gross_sales_today,
       (SELECT COALESCE(SUM(f.amount), 0) FROM refunds f WHERE f.restaurant_id = r.id AND f.status = 'approved' AND f.approved_at >= ${DAY_START}) AS refunds_today,
       (SELECT COUNT(*) FROM refunds f WHERE f.restaurant_id = r.id AND f.status = 'pending')::int AS pending_refunds,
       (SELECT COUNT(*) FROM shifts s WHERE s.restaurant_id = r.id AND s.status = 'open')::int AS open_shifts,
       (SELECT COUNT(*) FROM inventory_items i WHERE i.restaurant_id = r.id AND i.is_active AND i.is_low_stock)::int AS low_stock_alerts,
       (SELECT COUNT(*) FROM print_jobs j WHERE j.restaurant_id = r.id AND j.status = 'failed')::int AS failed_print_jobs
     FROM restaurants r WHERE r.id = $1`,
    [rid]
  );

  const [lowStock, shifts] = await Promise.all([
    pool.query(
      `SELECT id, name, unit, quantity, min_quantity FROM inventory_items
        WHERE restaurant_id = $1 AND is_active AND is_low_stock ORDER BY (quantity - min_quantity) LIMIT 10`,
      [rid]
    ),
    pool.query(
      `SELECT s.id, s.staff_id, st.name AS staff_name, st.role AS staff_role, s.opened_at, s.opening_cash
         FROM shifts s JOIN staff st ON st.id = s.staff_id
        WHERE s.restaurant_id = $1 AND s.status = 'open' ORDER BY s.opened_at`,
      [rid]
    ),
  ]);

  const gross = Number(m[0].gross_sales_today);
  const refunds = Number(m[0].refunds_today);
  res.json({
    metrics: {
      orders_today: m[0].orders_today,
      open_orders: m[0].open_orders,
      gross_sales_today: gross,
      refunds_today: refunds,
      net_revenue_today: Math.round((gross - refunds) * 100) / 100,
      pending_refunds: m[0].pending_refunds,
      open_shifts: m[0].open_shifts,
      low_stock_alerts: m[0].low_stock_alerts,
      failed_print_jobs: m[0].failed_print_jobs,
    },
    low_stock_alerts: lowStock.rows,
    shifts: shifts.rows,
  });
}

/** GET /api/dashboard/recent-orders — آخر 10 طلبات اليوم. */
async function recentOrders(req, res) {
  const { rows } = await pool.query(
    `SELECT o.id, o.order_number, o.table_id, o.order_type, o.status, o.payment_status, o.grand_total, o.created_at,
            COALESCE((SELECT string_agg(DISTINCT p.method, ',') FROM payments p WHERE p.order_id = o.id), '') AS payment_methods
       FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
      WHERE o.restaurant_id = $1 AND o.created_at >= ${DAY_START}
      ORDER BY o.created_at DESC LIMIT 10`,
    [req.restaurant_id]
  );
  res.json({ recent_orders: rows });
}

module.exports = { overview, recentOrders };

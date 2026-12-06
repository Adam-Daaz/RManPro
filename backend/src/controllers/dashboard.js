"use strict";

const { pool } = require("../db/pool");

/**
 * GET /api/dashboard/overview - Overview metrics for dashboard
 */
async function overview(req, res) {
  try {
    const restaurantId = req.restaurant_id;

    const inventoryResult = await pool.query(
      `SELECT i.id, i.name, i.unit, i.quantity AS current_stock, i.min_quantity AS minimum_stock,
              (i.quantity <= i.min_quantity) AS is_low
         FROM inventory_items i
        WHERE i.restaurant_id = $1 AND i.is_active`,
      [restaurantId]
    );
    const inventory = inventoryResult.rows;
    const lowStockCount = inventory.filter((i) => i.is_low).length;

    const shiftsResult = await pool.query(
      `SELECT s.id, s.staff_id, st.name AS staff_name, st.role AS staff_role,
              s.opened_at, s.opening_cash, s.expected_cash, s.counted_cash, s.difference, s.status
         FROM shifts s
         LEFT JOIN staff st ON s.staff_id = st.id
        WHERE s.restaurant_id = $1 AND s.status = 'open'
        ORDER BY s.opened_at DESC`,
      [restaurantId]
    );
    const shifts = shiftsResult.rows;
    const openShifts = shifts.length;

    const ordersCountResult = await pool.query(
      "SELECT COUNT(*)::int AS total FROM orders WHERE restaurant_id = $1",
      [restaurantId]
    );
    const totalOrders = ordersCountResult.rows[0]?.total || 0;

    // Net collected, not gross: approved refunds leave the drawer too.
    const revenueResult = await pool.query(
      `SELECT
         (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE restaurant_id = $1)
         - (SELECT COALESCE(SUM(amount), 0) FROM refunds
             WHERE restaurant_id = $1 AND status = 'approved') AS revenue`,
      [restaurantId]
    );
    const revenue = Number(revenueResult.rows[0]?.revenue || 0);

    res.json({
      metrics: {
        total_orders: totalOrders,
        total_revenue: revenue,
        open_shifts: openShifts,
        low_stock_alerts: lowStockCount,
      },
      low_stock_alerts: inventory.filter((i) => i.is_low),
      shifts,
    });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

/**
 * GET /api/dashboard/recent-orders - Recent orders for dashboard
 */
async function recentOrders(req, res) {
  try {
    const restaurantId = req.restaurant_id;

    const shiftResult = await pool.query(
      "SELECT id FROM shifts WHERE restaurant_id = $1 AND status = 'open' ORDER BY opened_at DESC LIMIT 1",
      [restaurantId]
    );
    const shiftId = shiftResult.rows[0]?.id;

    let orders = [];
    if (shiftId) {
      const ordersResult = await pool.query(
        `SELECT o.id, o.table_id, o.status, o.payment_status, o.grand_total,
                 p.amount AS payment_amount, p.method AS payment_method
          FROM orders o
          LEFT JOIN payments p ON p.order_id = o.id
         WHERE o.shift_id = $1 AND o.restaurant_id = $2
         ORDER BY o.created_at DESC
         LIMIT 10`,
        [shiftId, restaurantId]
      );
      orders = ordersResult.rows;
    }

    res.json({ recent_orders: orders });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

module.exports = { overview, recentOrders };
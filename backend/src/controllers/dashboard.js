"use strict";

const { pool } = require("../db/pool");

/**
 * GET /api/dashboard/overview - Overview metrics for dashboard
 */
async function overview(req, res) {
  try {
    // Get inventory items and count low stock
    const inventoryResult = await pool.query(
      `SELECT i.id, i.name, i.unit,
         COALESCE(current_stock.current_stock, 0) as current_stock,
         i.min_quantity AS minimum_stock,
         CASE WHEN COALESCE(current_stock.current_stock, 0) <= i.min_quantity THEN 'low'
              ELSE 'ok' END AS status
       FROM inventory_items i
       LEFT JOIN (
         SELECT inventory_item_id, SUM(quantity) as current_stock
         FROM inventory_transactions
         WHERE type = 'usage'
         GROUP BY inventory_item_id
       ) AS current_stock ON i.id = current_stock.inventory_item_id`
    );
    const inventory = inventoryResult.rows;
    const lowStockCount = inventory.filter(i => i.status === 'low').length;

    // Get shifts (open only)
    const shiftsResult = await pool.query(
      `SELECT s.id, s.staff_id, st.name AS staff_name, st.role AS staff_role,
              s.opened_at, s.opening_cash, s.counted_cash,
              (s.counted_cash - s.opening_cash)::numeric AS difference,
              s.status
       FROM shifts s
       LEFT JOIN staff st ON s.staff_id = st.id
       WHERE s.restaurant_id = (SELECT restaurant_id FROM staff WHERE id = (SELECT staff_id FROM shifts WHERE status = 'open' LIMIT 1))
       AND s.status = 'open'`
    );
    const shifts = shiftsResult.rows;
    const openShifts = shifts.length;

    // Calculate revenue (simplified: sum of differences from open shifts)
    const revenue = (shifts.reduce((sum, s) => sum + Number(s.difference || 0), 0) || 0).toFixed(2);

    res.json({
      metrics: {
        total_orders: inventory.length,
        total_revenue: parseFloat(revenue),
        open_shifts: openShifts,
        low_stock_alerts: lowStockCount,
      },
      low_stock_alerts: inventory.filter(i => i.status === 'low'),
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
    // Get current shift
    const shiftResult = await pool.query(
      `SELECT id FROM shifts WHERE status = 'open' LIMIT 1`
    );
    const shiftId = shiftResult.rows[0]?.id;

    let orders = [];
    if (shiftId) {
      const ordersResult = await pool.query(
        `SELECT o.id, o.table_id, o.status, o.payment_status, o.grand_total,
                 p.amount AS payment_amount, p.payment_method
          FROM orders o
          LEFT JOIN payments p ON p.order_id = o.id
         WHERE o.shift_id = $1
         ORDER BY o.created_at DESC
         LIMIT 10`,
        [shiftId]
      );
      orders = ordersResult.rows;
    }

    res.json({ recent_orders: orders });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

module.exports = { overview, recentOrders };
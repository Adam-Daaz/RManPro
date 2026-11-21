"use strict";

const express = require("express");
const { authenticateToken } = require("../middleware/auth");
const { listInventory, listLowStockAlerts } = require("../controllers/inventory");
const { currentShift, listShifts, shiftOrders } = require("../controllers/shifts");

const router = express.Router();

// GET /api/dashboard/overview - overview metrics
router.get("/overview", authenticateToken, async (req, res) => {
  try {
    // Get inventory items count and low stock
    const inventoryResult = await listInventory(req, res);
    const inventory = inventoryResult?.body?.items || [];
    const lowStockCount = inventory.filter(i => i.status === 'low').length;

    // Get shifts count (open only)
    const shiftsResult = await listShifts(req, res);
    const shifts = shiftsResult?.body?.shifts || [];
    const openShifts = shifts.filter(s => s.status === 'open').length;

    // Calculate total revenue from completed orders (paid)
    // This is a simplified calculation - in production would sum payments
    const revenue = (shifts.reduce((sum, s) => sum + (s.difference || 0), 0) || 0).toFixed(2);

    res.json({
      metrics: {
        total_orders: inventory.length, // simplified
        total_revenue: parseFloat(revenue),
        open_shifts: openShifts,
        low_stock_alerts: lowStockCount,
      },
      low_stock_alerts: (await listLowStockAlerts(req, res)).body.alerts || [],
      shifts: shifts,
    });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
});

// GET /api/dashboard/recent-orders - recent orders
router.get("/recent-orders", authenticateToken, async (req, res) => {
  try {
    // Get current shift orders
    const shiftResult = await currentShift(req, res);
    const shift = shiftResult?.body?.shift;
    let orders = [];

    if (shift && shift.id) {
      const ordersResult = await shiftOrders(req, res);
      orders = ordersResult?.body?.orders || [];
    }

    // Sort by creation date (most recent first) and take latest 10
    orders.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    orders = orders.slice(0, 10);

    res.json({ recent_orders: orders });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
});

module.exports = router;
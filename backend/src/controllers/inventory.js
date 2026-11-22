"use strict";

const { pool } = require("../db/pool");

/**
 * GET /api/inventory - List inventory items with stock levels
 */
async function listInventory(req, res) {
  const restaurantId = req.restaurant_id;
  const result = await pool.query(
    `SELECT i.id, i.name, i.unit, i.quantity AS current_stock,
            i.min_quantity AS minimum_stock,
            (i.quantity <= i.min_quantity) AS is_low
       FROM inventory_items i
      WHERE i.restaurant_id = $1 AND i.is_active
      ORDER BY i.name`,
    [restaurantId]
  );
  res.json({ items: result.rows });
}

/**
 * GET /api/inventory/alerts - Low stock alerts
 */
async function listLowStockAlerts(req, res) {
  const restaurantId = req.restaurant_id;
  const result = await pool.query(
    `SELECT i.id, i.name, i.unit, i.quantity AS current_stock, i.min_quantity AS minimum_stock
       FROM inventory_items i
      WHERE i.restaurant_id = $1 AND i.is_active AND i.quantity <= i.min_quantity
      ORDER BY i.name`,
    [restaurantId]
  );
  res.json({ alerts: result.rows });
}

module.exports = { listInventory, listLowStockAlerts };
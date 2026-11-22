"use strict";

const { pool } = require("../db/pool");

/**
 * GET /api/inventory - List inventory items with stock levels
 */
async function listInventory(req, res) {
  const result = await pool.query(
    `SELECT i.id, i.name, i.unit, COALESCE(current_stock.current_stock, 0) AS current_stock,
       i.min_quantity AS minimum_stock,
       CASE WHEN COALESCE(current_stock.current_stock, 0) <= i.min_quantity THEN 'low'
            ELSE 'ok' END AS status
       FROM inventory_items i
       LEFT JOIN (
         SELECT inventory_item_id, SUM(quantity) as current_stock
         FROM inventory_transactions
         WHERE type = 'usage'
         GROUP BY inventory_item_id
       ) AS current_stock ON i.id = current_stock.inventory_item_id
       ORDER BY i.name`
  );
  res.json({ items: result.rows });
}

/**
 * POST /api/inventory/deduct - Deduct inventory (internal, called by order triggers)
 * Body: { inventory_item_id, quantity, order_id }
 */
async function deductInventory(req, res) {
  const { inventory_item_id, quantity, order_id } = req.body;

  if (!inventory_item_id || !quantity) {
    return res.status(400).json({
      error: { code: "validation_error", message: "inventory_item_id and quantity are required" },
    });
  }

  const result = await pool.query(
    `SELECT deduct_inventory_on_confirm($1, $2, $3)`,
    [inventory_item_id, quantity, order_id]
  );

  res.json({ result: result.rows[0] });
}

/**
 * GET /api/inventory/alerts - Low stock alerts
 */
async function listLowStockAlerts(req, res) {
  const result = await pool.query(
    `SELECT i.id, i.name, i.unit, COALESCE(current_stock.current_stock, 0) AS current_stock, i.min_quantity AS minimum_stock
       FROM inventory_items i
       LEFT JOIN (
         SELECT inventory_item_id, SUM(quantity) as current_stock
         FROM inventory_transactions
         WHERE type = 'usage'
         GROUP BY inventory_item_id
       ) AS current_stock ON i.id = current_stock.inventory_item_id
       WHERE COALESCE(current_stock.current_stock, 0) <= i.min_quantity
       ORDER BY i.name`
  );
  res.json({ alerts: result.rows });
}

module.exports = { listInventory, deductInventory, listLowStockAlerts };
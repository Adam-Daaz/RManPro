"use strict";

const crypto = require("node:crypto");
const { pool } = require("../db/pool");

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u;
const TX_TYPES = new Set(["purchase", "usage", "waste", "adjustment", "refund_in", "count"]);

function isUuid(v) {
  return typeof v === "string" && UUID_RE.test(v.trim());
}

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

/**
 * GET /api/inventory/transactions - Auditable stock movement log
 */
async function listInventoryTransactions(req, res) {
  const restaurantId = req.restaurant_id;
  const { item_id, type, order_id } = req.query;
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);

  const params = [restaurantId];
  let where = "WHERE t.restaurant_id = $1";
  if (item_id) {
    if (!isUuid(item_id)) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid item_id" } });
    }
    params.push(item_id.trim());
    where += ` AND t.inventory_item_id = $${params.length}`;
  }
  if (type) {
    if (!TX_TYPES.has(type)) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid type" } });
    }
    params.push(type);
    where += ` AND t.type = $${params.length}`;
  }
  if (order_id) {
    if (!isUuid(order_id)) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid order_id" } });
    }
    params.push(order_id.trim());
    where += ` AND t.order_id = $${params.length}`;
  }

  params.push(limit, offset);
  const result = await pool.query(
    `SELECT t.id, t.inventory_item_id, i.name AS item_name, i.unit,
            t.type, t.qty_change, t.qty_after, t.unit_cost, t.order_id,
            t.refund_id, t.staff_id, t.note, t.created_at
       FROM inventory_transactions t
       JOIN inventory_items i ON i.id = t.inventory_item_id
      ${where}
      ORDER BY t.created_at DESC, t.id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );

  res.json({ transactions: result.rows, limit, offset });
}

/**
 * POST /api/inventory/transactions - Record a manual stock movement
 */
async function recordInventoryTransaction(req, res) {
  const restaurantId = req.restaurant_id;
  const {
    inventory_item_id,
    type,
    qty_change,
    unit_cost,
    note,
    order_id,
    refund_id,
    idempotency_key,
  } = req.body || {};

  const key = idempotency_key && String(idempotency_key).trim()
    ? String(idempotency_key).trim()
    : crypto.randomUUID();

  if (!isUuid(inventory_item_id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid inventory_item_id" } });
  }
  if (!TX_TYPES.has(type)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid type" } });
  }
  if (typeof qty_change !== "number" || !Number.isFinite(qty_change) || qty_change === 0) {
    return res.status(400).json({ error: { code: "validation_error", message: "qty_change must be a non-zero number" } });
  }
  if (order_id && !isUuid(order_id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid order_id" } });
  }
  if (refund_id && !isUuid(refund_id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid refund_id" } });
  }
  if (unit_cost != null && (typeof unit_cost !== "number" || unit_cost < 0)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid unit_cost" } });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const existing = await client.query(
      `SELECT id, inventory_item_id, type, qty_change, qty_after, unit_cost, order_id, refund_id, staff_id, note, created_at, idempotency_key
         FROM inventory_transactions
        WHERE restaurant_id = $1 AND idempotency_key = $2`,
      [restaurantId, key]
    );
    if (existing.rows.length > 0) {
      await client.query("ROLLBACK");
      return res.status(200).json({
        transaction: existing.rows[0],
        message: "movement already recorded (idempotent)",
      });
    }

    const itemResult = await client.query(
      "SELECT id, quantity FROM inventory_items WHERE id = $1 AND restaurant_id = $2 AND is_active = TRUE",
      [inventory_item_id.trim(), restaurantId]
    );
    if (itemResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "inventory item not found" } });
    }

    if (order_id) {
      const orderResult = await client.query(
        "SELECT id FROM orders WHERE id = $1 AND restaurant_id = $2",
        [order_id.trim(), restaurantId]
      );
      if (orderResult.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
      }
    }
    if (refund_id) {
      const refundResult = await client.query(
        "SELECT id FROM refunds WHERE id = $1 AND restaurant_id = $2",
        [refund_id.trim(), restaurantId]
      );
      if (refundResult.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: { code: "not_found", message: "refund not found" } });
      }
    }

    const newQty = Number(itemResult.rows[0].quantity) + qty_change;
    await client.query(
      "UPDATE inventory_items SET quantity = $1 WHERE id = $2",
      [newQty, inventory_item_id.trim()]
    );

    const txResult = await client.query(
      `INSERT INTO inventory_transactions
         (restaurant_id, inventory_item_id, type, qty_change, qty_after, unit_cost, order_id, refund_id, staff_id, note, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING id, inventory_item_id, type, qty_change, qty_after, unit_cost, order_id, refund_id, staff_id, note, idempotency_key, created_at`,
      [
        restaurantId,
        inventory_item_id.trim(),
        type,
        qty_change,
        newQty,
        unit_cost != null ? unit_cost : null,
        order_id ? order_id.trim() : null,
        refund_id ? refund_id.trim() : null,
        req.user ? req.user.sub : null,
        note ? String(note).trim() : null,
        key,
      ]
    );

    await client.query("COMMIT");
    res.status(201).json({ transaction: txResult.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  } finally {
    client.release();
  }
}

/**
 * GET /api/inventory/usage - List item/modifier -> inventory usage mappings
 */
async function listInventoryUsage(req, res) {
  const restaurantId = req.restaurant_id;
  const { menu_item_id, inventory_item_id, modifier_id } = req.query;

  const params = [restaurantId];
  let where = "WHERE u.restaurant_id = $1";
  if (menu_item_id) {
    if (!isUuid(menu_item_id)) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid menu_item_id" } });
    }
    params.push(menu_item_id.trim());
    where += ` AND u.menu_item_id = $${params.length}`;
  }
  if (inventory_item_id) {
    if (!isUuid(inventory_item_id)) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid inventory_item_id" } });
    }
    params.push(inventory_item_id.trim());
    where += ` AND u.inventory_item_id = $${params.length}`;
  }
  if (modifier_id) {
    if (!isUuid(modifier_id)) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid modifier_id" } });
    }
    params.push(modifier_id.trim());
    where += ` AND u.modifier_id = $${params.length}`;
  }

  const result = await pool.query(
    `SELECT u.id, u.restaurant_id, u.menu_item_id, m.name AS menu_item_name,
            u.modifier_id, u.inventory_item_id, i.name AS inventory_item_name,
            i.unit, u.qty_per_unit, u.created_at
       FROM inventory_usage u
       LEFT JOIN menu_items m ON m.id = u.menu_item_id
       JOIN inventory_items i ON i.id = u.inventory_item_id
      ${where}
      ORDER BY u.created_at DESC`,
    params
  );

  res.json({ usage: result.rows });
}

/**
 * POST /api/inventory/usage - Create a usage mapping
 */
async function createInventoryUsage(req, res) {
  const restaurantId = req.restaurant_id;
  const { menu_item_id, modifier_id, inventory_item_id, qty_per_unit } = req.body || {};

  if (!inventory_item_id || !isUuid(inventory_item_id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid inventory_item_id" } });
  }
  if (menu_item_id && !isUuid(menu_item_id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid menu_item_id" } });
  }
  if (modifier_id && !isUuid(modifier_id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid modifier_id" } });
  }
  if (!menu_item_id && !modifier_id) {
    return res.status(400).json({ error: { code: "validation_error", message: "menu_item_id or modifier_id is required" } });
  }
  if (typeof qty_per_unit !== "number" || !Number.isFinite(qty_per_unit) || qty_per_unit <= 0) {
    return res.status(400).json({ error: { code: "validation_error", message: "qty_per_unit must be a positive number" } });
  }

  // verify inventory item ownership
  const itemCheck = await pool.query(
    "SELECT id FROM inventory_items WHERE id = $1 AND restaurant_id = $2",
    [inventory_item_id.trim(), restaurantId]
  );
  if (itemCheck.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "inventory item not found" } });
  }

  if (menu_item_id) {
    const menuCheck = await pool.query(
      "SELECT id FROM menu_items WHERE id = $1 AND restaurant_id = $2",
      [menu_item_id.trim(), restaurantId]
    );
    if (menuCheck.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "menu item not found" } });
    }
  }
  if (modifier_id) {
    const modCheck = await pool.query(
      "SELECT id FROM modifiers WHERE id = $1 AND restaurant_id = $2",
      [modifier_id.trim(), restaurantId]
    );
    if (modCheck.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "modifier not found" } });
    }
  }

  try {
    const result = await pool.query(
      `INSERT INTO inventory_usage (restaurant_id, menu_item_id, modifier_id, inventory_item_id, qty_per_unit)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, restaurant_id, menu_item_id, modifier_id, inventory_item_id, qty_per_unit, created_at`,
      [
        restaurantId,
        menu_item_id ? menu_item_id.trim() : null,
        modifier_id ? modifier_id.trim() : null,
        inventory_item_id.trim(),
        qty_per_unit,
      ]
    );
    res.status(201).json({ usage: result.rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: { code: "conflict", message: "usage mapping already exists" } });
    }
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

/**
 * DELETE /api/inventory/usage/:id - Remove a usage mapping
 */
async function deleteInventoryUsage(req, res) {
  const restaurantId = req.restaurant_id;
  const { id } = req.params;
  if (!isUuid(id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  }

  const result = await pool.query(
    "DELETE FROM inventory_usage WHERE id = $1 AND restaurant_id = $2 RETURNING id",
    [id.trim(), restaurantId]
  );
  if (result.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "usage mapping not found" } });
  }
  res.json({ message: "usage mapping deleted", id: result.rows[0].id });
}

module.exports = {
  listInventory,
  listLowStockAlerts,
  listInventoryTransactions,
  recordInventoryTransaction,
  listInventoryUsage,
  createInventoryUsage,
  deleteInventoryUsage,
};

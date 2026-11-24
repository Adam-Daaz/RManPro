"use strict";

const { pool } = require("../db/pool");
const { withTransaction } = require("../db/tx");
const { badRequest, notFound } = require("../lib/http-error");

const ITEM_COLUMNS = "id, name, sku, unit, quantity, min_quantity, unit_cost, supplier, is_low_stock";

// ── GET /api/inventory[?low_stock=true] ──────────────────────────────────────
async function listInventory(req, res) {
  const lowOnly = req.query.low_stock === "true";
  const { rows } = await pool.query(
    `SELECT ${ITEM_COLUMNS} FROM inventory_items
      WHERE restaurant_id = $1 AND is_active = true ${lowOnly ? "AND is_low_stock" : ""}
      ORDER BY name`,
    [req.restaurant_id]
  );
  res.json({ items: rows });
}

// ── GET /api/inventory/alerts ────────────────────────────────────────────────
async function listLowStockAlerts(req, res) {
  const { rows } = await pool.query(
    `SELECT ${ITEM_COLUMNS} FROM inventory_items
      WHERE restaurant_id = $1 AND is_active = true AND is_low_stock
      ORDER BY (quantity - min_quantity), name`,
    [req.restaurant_id]
  );
  res.json({ alerts: rows });
}

// ── GET /api/inventory/report ────────────────────────────────────────────────
async function inventoryReport(req, res) {
  const { rows } = await pool.query(
    `SELECT ${ITEM_COLUMNS}, ROUND(quantity * unit_cost, 2) AS stock_value
       FROM inventory_items WHERE restaurant_id = $1 AND is_active = true ORDER BY stock_value DESC, name`,
    [req.restaurant_id]
  );
  const total = rows.reduce((t, r) => t + Number(r.stock_value), 0);
  res.json({
    summary: {
      items: rows.length,
      low_stock: rows.filter((r) => r.is_low_stock).length,
      total_value: Math.round(total * 100) / 100,
    },
    items: rows,
  });
}

// يطبّق حركة على صنف مقفول ويسجّلها (نفس أسلوب trigger الخصم عند التأكيد: تحديث الكمية + qty_after).
async function applyMovement(client, { item, type, change, unitCost, note, staffId }) {
  const after = Number(item.quantity) + change;
  if (after < 0) throw badRequest(`insufficient stock for "${item.name}" (available ${item.quantity})`);

  await client.query(
    "UPDATE inventory_items SET quantity = $2, unit_cost = COALESCE($3, unit_cost) WHERE id = $1",
    [item.id, after, type === "purchase" ? unitCost ?? null : null]
  );
  const { rows } = await client.query(
    `INSERT INTO inventory_transactions
       (restaurant_id, inventory_item_id, type, qty_change, qty_after, unit_cost, staff_id, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, type, qty_change, qty_after, created_at`,
    [item.restaurant_id, item.id, type, change, after, unitCost ?? null, staffId, note || null]
  );
  return rows[0];
}

async function lockItem(client, restaurantId, id) {
  const { rows } = await client.query(
    "SELECT * FROM inventory_items WHERE id = $1 AND restaurant_id = $2 AND is_active = true FOR UPDATE",
    [id, restaurantId]
  );
  if (!rows[0]) throw notFound("inventory item not found");
  return rows[0];
}

// ── POST /api/inventory ──────────────────────────────────────────────────────
async function createItem(req, res) {
  const b = req.body;
  const item = await withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO inventory_items (restaurant_id, name, sku, unit, quantity, min_quantity, unit_cost, supplier)
       VALUES ($1, $2, $3, $4, 0, $5, $6, $7) RETURNING id`,
      [req.restaurant_id, b.name, b.sku || null, b.unit, b.min_quantity, b.unit_cost, b.supplier || null]
    );
    if (b.quantity > 0) {
      const created = await lockItem(client, req.restaurant_id, rows[0].id);
      await applyMovement(client, {
        item: created, type: "adjustment", change: b.quantity, unitCost: b.unit_cost,
        note: "initial stock", staffId: req.user.sub,
      });
    }
    return (await client.query(`SELECT ${ITEM_COLUMNS} FROM inventory_items WHERE id = $1`, [rows[0].id])).rows[0];
  });
  res.status(201).json({ item });
}

// ── POST /api/inventory/:id/adjust ───────────────────────────────────────────
async function adjustItem(req, res) {
  const { type, quantity, unit_cost: unitCost, note } = req.body;

  const result = await withTransaction(async (client) => {
    const item = await lockItem(client, req.restaurant_id, req.params.id);

    let change;
    if (type === "purchase") {
      if (quantity <= 0) throw badRequest("quantity must be positive for a purchase");
      change = quantity;
    } else if (type === "waste") {
      if (quantity <= 0) throw badRequest("quantity must be positive for waste");
      change = -quantity;
    } else if (type === "adjustment") {
      if (quantity === 0) throw badRequest("adjustment quantity cannot be zero");
      change = quantity;
    } else {
      if (quantity < 0) throw badRequest("counted quantity cannot be negative");
      change = quantity - Number(item.quantity);
      if (change === 0) throw badRequest("counted quantity equals the current stock: nothing to record");
    }

    const movement = await applyMovement(client, { item, type, change, unitCost, note, staffId: req.user.sub });
    const fresh = await client.query(`SELECT ${ITEM_COLUMNS} FROM inventory_items WHERE id = $1`, [item.id]);
    return { item: fresh.rows[0], movement };
  });
  res.status(201).json(result);
}

// ── POST /api/inventory/bulk-purchase ────────────────────────────────────────
async function bulkPurchase(req, res) {
  const { items, note } = req.body;
  const received = await withTransaction(async (client) => {
    const out = [];
    for (const line of items) {
      const item = await lockItem(client, req.restaurant_id, line.inventory_item_id);
      const movement = await applyMovement(client, {
        item, type: "purchase", change: line.quantity, unitCost: line.unit_cost, note, staffId: req.user.sub,
      });
      out.push({ inventory_item_id: item.id, name: item.name, ...movement });
    }
    return out;
  });
  res.status(201).json({ received });
}

// ── GET /api/inventory/:id/transactions ──────────────────────────────────────
async function itemTransactions(req, res) {
  const owned = await pool.query("SELECT id FROM inventory_items WHERE id = $1 AND restaurant_id = $2", [
    req.params.id,
    req.restaurant_id,
  ]);
  if (!owned.rows[0]) throw notFound("inventory item not found");

  const { rows } = await pool.query(
    `SELECT t.id, t.type, t.qty_change, t.qty_after, t.unit_cost, t.order_id, t.refund_id, t.note, t.created_at,
            s.name AS staff_name
       FROM inventory_transactions t LEFT JOIN staff s ON s.id = t.staff_id
      WHERE t.inventory_item_id = $1 ORDER BY t.created_at DESC, t.id DESC LIMIT 200`,
    [req.params.id]
  );
  res.json({ transactions: rows });
}

module.exports = { listInventory, listLowStockAlerts, inventoryReport, createItem, adjustItem, bulkPurchase, itemTransactions };

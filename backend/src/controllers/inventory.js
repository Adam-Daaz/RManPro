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

/**
 * GET /api/inventory/expiring - items expiring within ?days (default 30)
 */
async function listExpiringItems(req, res) {
  const restaurantId = req.restaurant_id;
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
  const result = await pool.query(
    `SELECT i.id, i.name, i.unit, i.quantity AS current_stock,
            i.expiry_date, i.batch_no,
            (i.expiry_date < CURRENT_DATE) AS is_expired,
            (i.expiry_date - CURRENT_DATE) AS days_until_expiry
       FROM inventory_items i
      WHERE i.restaurant_id = $1 AND i.is_active = TRUE
        AND i.expiry_date IS NOT NULL
        AND i.expiry_date <= (CURRENT_DATE + ($2 || ' days')::interval)
      ORDER BY i.expiry_date ASC, i.name`,
    [restaurantId, days]
  );
  res.json({ items: result.rows, days });
}

/**
 * GET /api/inventory/reorder - items at or below reorder point
 */
async function listReorderItems(req, res) {
  const restaurantId = req.restaurant_id;
  const result = await pool.query(
    `SELECT i.id, i.name, i.unit, i.quantity AS current_stock,
            i.min_quantity AS minimum_stock, i.reorder_point, i.reorder_qty,
            i.supplier
       FROM inventory_items i
      WHERE i.restaurant_id = $1 AND i.is_active = TRUE
        AND i.quantity <= GREATEST(i.min_quantity, i.reorder_point)
      ORDER BY i.name`,
    [restaurantId]
  );
  res.json({ items: result.rows });
}

/**
 * GET /api/inventory/purchase-orders - list POs
 */
async function listPurchaseOrders(req, res) {
  const restaurantId = req.restaurant_id;
  const result = await pool.query(
    `SELECT po.id, po.supplier, po.status, po.notes, po.created_at, po.received_at,
            (SELECT COUNT(*)::int FROM purchase_order_items poi WHERE poi.purchase_order_id = po.id) AS item_count,
            (SELECT COALESCE(SUM(poi.quantity * COALESCE(poi.unit_cost,0)),0) FROM purchase_order_items poi WHERE poi.purchase_order_id = po.id) AS total_cost
       FROM purchase_orders po
      WHERE po.restaurant_id = $1
      ORDER BY po.created_at DESC`,
    [restaurantId]
  );
  res.json({ purchase_orders: result.rows });
}

/**
 * POST /api/inventory/purchase-orders - create a PO (draft/ordered)
 */
async function createPurchaseOrder(req, res) {
  const restaurantId = req.restaurant_id;
  const { supplier, notes, status, items } = req.body || {};
  const poStatus = status && ["draft", "ordered"].includes(status) ? status : "draft";
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: { code: "validation_error", message: "items (non-empty array) are required" } });
  }
  for (const it of items) {
    if (!isUuid(it.inventory_item_id)) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid inventory_item_id" } });
    }
    if (typeof it.quantity !== "number" || !Number.isFinite(it.quantity) || it.quantity <= 0) {
      return res.status(400).json({ error: { code: "validation_error", message: "quantity must be a positive number" } });
    }
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const po = await client.query(
      `INSERT INTO purchase_orders (restaurant_id, supplier, status, notes, created_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, status, created_at`,
      [restaurantId, supplier ? String(supplier).trim() : null, poStatus, notes ? String(notes).trim() : null, req.user ? req.user.sub : null]
    );
    const poId = po.rows[0].id;
    for (const it of items) {
      const chk = await client.query(
        "SELECT id FROM inventory_items WHERE id = $1 AND restaurant_id = $2",
        [it.inventory_item_id.trim(), restaurantId]
      );
      if (chk.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: { code: "not_found", message: "inventory item not found" } });
      }
      await client.query(
        `INSERT INTO purchase_order_items (purchase_order_id, inventory_item_id, quantity, unit_cost, expiry_date, batch_no)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          poId,
          it.inventory_item_id.trim(),
          it.quantity,
          it.unit_cost != null ? it.unit_cost : null,
          it.expiry_date || null,
          it.batch_no ? String(it.batch_no).trim() : null,
        ]
      );
    }
    await client.query("COMMIT");
    res.status(201).json({ purchase_order: { id: poId, status: po.rows[0].status, created_at: po.rows[0].created_at } });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  } finally {
    client.release();
  }
}

/**
 * GET /api/inventory/purchase-orders/:id - PO detail
 */
async function getPurchaseOrder(req, res) {
  const restaurantId = req.restaurant_id;
  const { id } = req.params;
  if (!isUuid(id)) return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  const po = await pool.query(
    "SELECT * FROM purchase_orders WHERE id = $1 AND restaurant_id = $2",
    [id.trim(), restaurantId]
  );
  if (po.rows.length === 0) return res.status(404).json({ error: { code: "not_found", message: "purchase order not found" } });
  const items = await pool.query(
    `SELECT poi.*, i.name AS item_name, i.unit
       FROM purchase_order_items poi JOIN inventory_items i ON i.id = poi.inventory_item_id
      WHERE poi.purchase_order_id = $1`,
    [id.trim()]
  );
  res.json({ purchase_order: po.rows[0], items: items.rows });
}

/**
 * POST /api/inventory/purchase-orders/:id/receive - receive stock from a PO
 */
async function receivePurchaseOrder(req, res) {
  const restaurantId = req.restaurant_id;
  const { id } = req.params;
  if (!isUuid(id)) return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  const { items } = req.body || {};
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: { code: "validation_error", message: "items (non-empty array) are required" } });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const po = await client.query(
      "SELECT id, status FROM purchase_orders WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
      [id.trim(), restaurantId]
    );
    if (po.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "purchase order not found" } });
    }
    if (po.rows[0].status === "cancelled") {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: { code: "conflict", message: "purchase order is cancelled" } });
    }

    for (const it of items) {
      if (!isUuid(it.purchase_order_item_id)) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: { code: "validation_error", message: "invalid purchase_order_item_id" } });
      }
      const poi = await client.query(
        "SELECT * FROM purchase_order_items WHERE id = $1 AND purchase_order_id = $2 FOR UPDATE",
        [it.purchase_order_item_id.trim(), id.trim()]
      );
      if (poi.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: { code: "not_found", message: "purchase order item not found" } });
      }
      const row = poi.rows[0];
      const qty = typeof it.received_quantity === "number" && it.received_quantity > 0 ? it.received_quantity : row.quantity - row.received_quantity;
      if (qty <= 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: { code: "validation_error", message: "received_quantity must be positive" } });
      }

      // update received qty
      await client.query(
        "UPDATE purchase_order_items SET received_quantity = received_quantity + $1, expiry_date = COALESCE($2, expiry_date), batch_no = COALESCE($3, batch_no) WHERE id = $4",
        [qty, it.expiry_date || null, it.batch_no ? String(it.batch_no).trim() : null, row.id]
      );

      // update inventory stock
      const inv = await client.query(
        "SELECT quantity FROM inventory_items WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
        [row.inventory_item_id, restaurantId]
      );
      const newQty = Number(inv.rows[0].quantity) + qty;
      await client.query(
        "UPDATE inventory_items SET quantity = $1, expiry_date = COALESCE($2, expiry_date), batch_no = COALESCE($3, batch_no), unit_cost = COALESCE($4, unit_cost) WHERE id = $5",
        [newQty, it.expiry_date || row.expiry_date || null, it.batch_no ? String(it.batch_no).trim() : row.batch_no, it.unit_cost != null ? it.unit_cost : null, row.inventory_item_id]
      );

      // record transaction
      await client.query(
        `INSERT INTO inventory_transactions (restaurant_id, inventory_item_id, type, qty_change, qty_after, unit_cost, staff_id, note, idempotency_key)
         VALUES ($1, $2, 'purchase', $3, $4, $5, $6, $7, $8)`,
        [
          restaurantId,
          row.inventory_item_id,
          qty,
          newQty,
          it.unit_cost != null ? it.unit_cost : row.unit_cost,
          req.user ? req.user.sub : null,
          `PO receive ${id}`,
          require("node:crypto").randomUUID(),
        ]
      );
    }

    // mark PO received if all items fully received
    const remaining = await client.query(
      "SELECT COUNT(*)::int AS c FROM purchase_order_items WHERE purchase_order_id = $1 AND received_quantity < quantity",
      [id.trim()]
    );
    if (remaining.rows[0].c === 0) {
      await client.query(
        "UPDATE purchase_orders SET status = 'received', received_at = now(), updated_at = now() WHERE id = $1",
        [id.trim()]
      );
    } else {
      await client.query(
        "UPDATE purchase_orders SET status = 'ordered', updated_at = now() WHERE id = $1 AND status = 'draft'",
        [id.trim()]
      );
    }

    await client.query("COMMIT");
    res.json({ message: "stock received", purchase_order_id: id.trim() });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  } finally {
    client.release();
  }
}

module.exports = {
  listInventory,
  listLowStockAlerts,
  listInventoryTransactions,
  recordInventoryTransaction,
  listInventoryUsage,
  createInventoryUsage,
  deleteInventoryUsage,
  listExpiringItems,
  listReorderItems,
  listPurchaseOrders,
  createPurchaseOrder,
  getPurchaseOrder,
  receivePurchaseOrder,
};

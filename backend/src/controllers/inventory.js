"use strict";

const { handleError } = require("../lib/http-error");

const crypto = require("node:crypto");
const { pool } = require("../db/pool");
const { notifyLowStock } = require("../services/alerts");

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u;
const TX_TYPES = new Set(["purchase", "usage", "waste", "adjustment", "refund_in", "count", "transfer"]);

function isUuid(v) {
  return typeof v === "string" && UUID_RE.test(v.trim());
}

async function branchBelongsToRestaurant(restaurantId, branchId, client) {
  if (!branchId) return true;
  const q = client || require("../db/pool").pool;
  const result = await q.query(
    "SELECT 1 FROM branches WHERE id = $1 AND restaurant_id = $2",
    [branchId, restaurantId]
  );
  return result.rows.length > 0;
}

/**
 * GET /api/inventory - List inventory items with stock levels
 */
async function findOrCreateDestinationItem(client, restaurantId, srcRow, toBranchId) {
  const found = await client.query(
    "SELECT id FROM inventory_items WHERE restaurant_id = $1 AND name = $2 AND branch_id IS NOT DISTINCT FROM $3 LIMIT 1",
    [restaurantId, srcRow.name, toBranchId]
  );
  if (found.rows.length > 0) return found.rows[0].id;
  const created = await client.query(
    `INSERT INTO inventory_items (restaurant_id, name, unit, quantity, min_quantity, unit_cost, branch_id)
     VALUES ($1, $2, $3, 0, 0, $4, $5) RETURNING id`,
    [restaurantId, srcRow.name, srcRow.unit, srcRow.unit_cost, toBranchId]
  );
  return created.rows[0].id;
}

async function recordTransferMovement(client, params) {
  await client.query(
    `INSERT INTO inventory_transactions
       (restaurant_id, inventory_item_id, type, qty_change, qty_after, unit_cost, staff_id, note, idempotency_key, branch_id)
     VALUES ($1, $2, 'transfer', $3, $4, $5, $6, $7, $8, $9)`,
    [
      params.restaurantId,
      params.itemId,
      params.qtyChange,
      params.qtyAfter,
      params.unitCost,
      params.staffId,
      params.note,
      params.idempotencyKey,
      params.branchId,
    ]
  );
}

async function listInventory(req, res) {
  const restaurantId = req.restaurant_id;
  const branchId = req.query.branch_id || req.query.branch;
  if (branchId) {
    if (!isUuid(branchId)) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
    }
    if (!(await branchBelongsToRestaurant(restaurantId, branchId.trim()))) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
    }
  }
  const params = [restaurantId];
  let where = "WHERE i.restaurant_id = $1 AND i.is_active";
  if (branchId) {
    params.push(branchId.trim());
    where += ` AND i.branch_id = $${params.length}`;
  }

  // Pagination (optional). Omit limit for all rows (backward compat).
  const limitRaw = req.query.limit;
  const offsetRaw = req.query.offset;
  let limit = null;
  let offset = 0;
  if (limitRaw != null && limitRaw !== "") {
    const n = parseInt(limitRaw, 10);
    if (Number.isFinite(n) && n > 0) limit = Math.min(n, 500);
  }
  if (offsetRaw != null && offsetRaw !== "") {
    const n = parseInt(offsetRaw, 10);
    if (Number.isFinite(n) && n >= 0) offset = n;
  }

  const countResult = await pool.query(
    `SELECT COUNT(*)::int AS c FROM inventory_items i ${where}`,
    params
  );
  const total = countResult.rows[0].c;

  const qParams = [...params];
  let q = `SELECT i.id, i.name, i.unit, i.quantity AS current_stock,
            i.min_quantity AS minimum_stock, i.branch_id, i.unit_cost, i.yield_pct,
            i.purchase_unit, i.conversion_factor,
            (i.quantity <= i.min_quantity) AS is_low
       FROM inventory_items i
      ${where}
      ORDER BY i.name`;
  if (limit != null) {
    qParams.push(limit, offset);
    q += ` LIMIT $${qParams.length - 1} OFFSET $${qParams.length}`;
  }
  const result = await pool.query(q, qParams);
  res.json({ items: result.rows, total, limit: limit == null ? total : limit, offset });
}

/**
 * GET /api/inventory/alerts - Low stock alerts
 */
async function listLowStockAlerts(req, res) {
  const restaurantId = req.restaurant_id;
  const branchId = req.query.branch_id || req.query.branch;
  if (branchId && !isUuid(branchId)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
  }
  if (branchId && !(await branchBelongsToRestaurant(restaurantId, branchId.trim()))) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
  }
  const params = [restaurantId];
  let where = "WHERE i.restaurant_id = $1 AND i.is_active AND i.quantity <= i.min_quantity";
  if (branchId) {
    params.push(branchId.trim());
    where += ` AND i.branch_id = $${params.length}`;
  }
  const result = await pool.query(
    `SELECT i.id, i.name, i.unit, i.quantity AS current_stock, i.min_quantity AS minimum_stock, i.branch_id
       FROM inventory_items i
      ${where}
      ORDER BY i.name`,
    params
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
  const from = req.query.from;
  const to = req.query.to;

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
  if (from) {
    params.push(String(from).trim());
    where += ` AND t.created_at::date >= $${params.length}::date`;
  }
  if (to) {
    params.push(String(to).trim());
    where += ` AND t.created_at::date <= $${params.length}::date`;
  }

  const aggResult = await pool.query(
    `SELECT COUNT(*)::int AS c,
            COALESCE(SUM(CASE WHEN t.type = 'waste' THEN ABS(t.qty_change) * COALESCE(t.unit_cost, 0) ELSE 0 END), 0) AS waste_cost
       FROM inventory_transactions t
       JOIN inventory_items i ON i.id = t.inventory_item_id
      ${where}`,
    params
  );
  const total = aggResult.rows[0].c;
  const wasteCost = Number(aggResult.rows[0].waste_cost);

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

  res.json({ transactions: result.rows, total, limit, offset, waste_cost: wasteCost });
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
      "SELECT id, quantity, min_quantity, name, unit, branch_id, reorder_point, reorder_qty, supplier, unit_cost FROM inventory_items WHERE id = $1 AND restaurant_id = $2 AND is_active = TRUE FOR UPDATE",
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
    // Stock can never go negative: an adjustment or issue larger than what is
    // on hand is a data error, not a valid movement.
    if (newQty < 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        error: {
          code: "insufficient_stock",
          message: `only ${Number(itemResult.rows[0].quantity)} on hand`,
        },
      });
    }
    await client.query(
      "UPDATE inventory_items SET quantity = $1 WHERE id = $2",
      [newQty, inventory_item_id.trim()]
    );

    const txResult = await client.query(
      `INSERT INTO inventory_transactions
         (restaurant_id, inventory_item_id, type, qty_change, qty_after, unit_cost, order_id, refund_id, staff_id, note, idempotency_key, branch_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING id, inventory_item_id, type, qty_change, qty_after, unit_cost, order_id, refund_id, staff_id, note, idempotency_key, created_at, branch_id`,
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
        itemResult.rows[0].branch_id,
      ]
    );

    await client.query("COMMIT");

    // Tell the owner when this movement pushed the item to its minimum.
    const item = itemResult.rows[0];
    if (newQty <= Number(item.min_quantity)) {
      notifyLowStock(restaurantId, [
        {
          id: item.id,
          name: item.name,
          unit: item.unit,
          current_stock: newQty,
          minimum_stock: item.min_quantity,
        },
      ]).catch(() => {});
    }
    // Reorder automation: create a draft PO when stock hits reorder_point.
    if (Number(item.reorder_point) > 0 && newQty <= Number(item.reorder_point)) {
      createReorderDrafts(restaurantId).catch(() => {});
    }

    res.status(201).json({ transaction: txResult.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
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
            i.unit, i.unit_cost, i.purchase_unit, i.conversion_factor, i.yield_pct,
            u.qty_per_unit,
            u.sub_menu_item_id, s.name AS sub_menu_item_name,
            u.group_type, u.created_at
       FROM inventory_usage u
       LEFT JOIN menu_items m ON m.id = u.menu_item_id
       LEFT JOIN menu_items s ON s.id = u.sub_menu_item_id
       LEFT JOIN inventory_items i ON i.id = u.inventory_item_id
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
  const { menu_item_id, modifier_id, inventory_item_id, sub_menu_item_id, qty_per_unit } = req.body || {};
  const groupType = req.body && req.body.group_type === "pack" ? "pack" : "food";

  if (menu_item_id && !isUuid(menu_item_id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid menu_item_id" } });
  }
  if (modifier_id && !isUuid(modifier_id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid modifier_id" } });
  }
  if (inventory_item_id && !isUuid(inventory_item_id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid inventory_item_id" } });
  }
  if (sub_menu_item_id && !isUuid(sub_menu_item_id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid sub_menu_item_id" } });
  }
  if (!menu_item_id && !modifier_id) {
    return res.status(400).json({ error: { code: "validation_error", message: "menu_item_id or modifier_id is required" } });
  }
  if (Boolean(inventory_item_id) === Boolean(sub_menu_item_id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "exactly one of inventory_item_id or sub_menu_item_id is required" } });
  }
  if (typeof qty_per_unit !== "number" || !Number.isFinite(qty_per_unit) || qty_per_unit <= 0) {
    return res.status(400).json({ error: { code: "validation_error", message: "qty_per_unit must be a positive number" } });
  }

  // verify inventory item ownership
  if (inventory_item_id) {
    const itemCheck = await pool.query(
      "SELECT id FROM inventory_items WHERE id = $1 AND restaurant_id = $2",
      [inventory_item_id.trim(), restaurantId]
    );
    if (itemCheck.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "inventory item not found" } });
    }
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

  if (sub_menu_item_id) {
    if (!menu_item_id) {
      return res.status(400).json({ error: { code: "validation_error", message: "sub-recipes are only allowed on menu items" } });
    }
    const subId = sub_menu_item_id.trim();
    const parentId = menu_item_id.trim();
    if (subId === parentId) {
      return res.status(400).json({ error: { code: "validation_error", message: "a recipe cannot contain itself" } });
    }
    const subCheck = await pool.query(
      "SELECT id FROM menu_items WHERE id = $1 AND restaurant_id = $2",
      [subId, restaurantId]
    );
    if (subCheck.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "sub-recipe not found" } });
    }
    // Cycle guard: adding parent -> sub is safe only when sub cannot already
    // reach parent through its own sub-recipe lines.
    const cycle = await pool.query(
      `WITH RECURSIVE down AS (
         SELECT sub_menu_item_id AS node, ARRAY[menu_item_id] AS path
           FROM inventory_usage
          WHERE menu_item_id = $1 AND restaurant_id = $3 AND sub_menu_item_id IS NOT NULL
         UNION ALL
         SELECT u.sub_menu_item_id, d.path || u.menu_item_id
           FROM down d
           JOIN inventory_usage u ON u.menu_item_id = d.node AND u.restaurant_id = $3
          WHERE u.sub_menu_item_id IS NOT NULL AND NOT (u.menu_item_id = ANY(d.path))
       )
       SELECT 1 FROM down WHERE node = $2 LIMIT 1`,
      [subId, parentId, restaurantId]
    );
    if (cycle.rows.length > 0) {
      return res.status(409).json({ error: { code: "conflict", message: "sub-recipe would create a cycle" } });
    }
  }

  try {
    const result = await pool.query(
      `INSERT INTO inventory_usage (restaurant_id, menu_item_id, modifier_id, inventory_item_id, sub_menu_item_id, qty_per_unit, group_type)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, restaurant_id, menu_item_id, modifier_id, inventory_item_id, sub_menu_item_id, qty_per_unit, group_type, created_at`,
      [
        restaurantId,
        menu_item_id ? menu_item_id.trim() : null,
        modifier_id ? modifier_id.trim() : null,
        inventory_item_id ? inventory_item_id.trim() : null,
        sub_menu_item_id ? sub_menu_item_id.trim() : null,
        qty_per_unit,
        groupType,
      ]
    );
    res.status(201).json({ usage: result.rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: { code: "conflict", message: "usage mapping already exists" } });
    }
    handleError(res, err, req);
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
  const branchId = req.query.branch_id || req.query.branch;
  if (branchId && !isUuid(branchId)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
  }
  if (branchId && !(await branchBelongsToRestaurant(restaurantId, branchId.trim()))) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
  }
  const params = [restaurantId, days];
  let where = "WHERE i.restaurant_id = $1 AND i.is_active = TRUE AND i.expiry_date IS NOT NULL AND i.expiry_date <= (CURRENT_DATE + ($2 || ' days')::interval)";
  if (branchId) {
    params.push(branchId.trim());
    where += ` AND i.branch_id = $${params.length}`;
  }
  const result = await pool.query(
    `SELECT i.id, i.name, i.unit, i.quantity AS current_stock, i.branch_id,
            i.expiry_date, i.batch_no,
            (i.expiry_date < CURRENT_DATE) AS is_expired,
            (i.expiry_date - CURRENT_DATE) AS days_until_expiry
       FROM inventory_items i
      ${where}
      ORDER BY i.expiry_date ASC, i.name`,
    params
  );
  res.json({ items: result.rows, days });
}

/**
 * GET /api/inventory/reorder - items at or below reorder point
 */
async function listReorderItems(req, res) {
  const restaurantId = req.restaurant_id;
  const branchId = req.query.branch_id || req.query.branch;
  if (branchId && !isUuid(branchId)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
  }
  if (branchId && !(await branchBelongsToRestaurant(restaurantId, branchId.trim()))) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
  }
  const params = [restaurantId];
  let where = "WHERE i.restaurant_id = $1 AND i.is_active = TRUE AND i.quantity <= GREATEST(i.min_quantity, i.reorder_point)";
  if (branchId) {
    params.push(branchId.trim());
    where += ` AND i.branch_id = $${params.length}`;
  }
  const result = await pool.query(
    `SELECT i.id, i.name, i.unit, i.quantity AS current_stock, i.branch_id,
            i.min_quantity AS minimum_stock, i.reorder_point, i.reorder_qty,
            i.supplier
       FROM inventory_items i
      ${where}
      ORDER BY i.name`,
    params
  );
  res.json({ items: result.rows });
}

/**
 * GET /api/inventory/purchase-orders - list POs
 */
async function listPurchaseOrders(req, res) {
  const restaurantId = req.restaurant_id;
  const branchId = req.query.branch_id || req.query.branch;
  if (branchId && !isUuid(branchId)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
  }
  if (branchId && !(await branchBelongsToRestaurant(restaurantId, branchId.trim()))) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
  }
  const params = [restaurantId];
  let where = "WHERE po.restaurant_id = $1";
  if (branchId) {
    params.push(branchId.trim());
    where += ` AND po.branch_id = $${params.length}`;
  }
  const result = await pool.query(
    `SELECT po.id, po.supplier, po.status, po.notes, po.branch_id, po.created_at, po.received_at,
            (SELECT COUNT(*)::int FROM purchase_order_items poi WHERE poi.purchase_order_id = po.id) AS item_count,
            (SELECT COALESCE(SUM(poi.quantity * COALESCE(poi.unit_cost,0)),0) FROM purchase_order_items poi WHERE poi.purchase_order_id = po.id) AS total_cost
       FROM purchase_orders po
      ${where}
      ORDER BY po.created_at DESC`,
    params
  );
  res.json({ purchase_orders: result.rows });
}

/**
 * POST /api/inventory/purchase-orders - create a PO (draft/ordered)
 */
async function createPurchaseOrder(req, res) {
  const restaurantId = req.restaurant_id;
  const { supplier, notes, status, items, branch_id, branch } = req.body || {};
  const poStatus = status && ["draft", "ordered"].includes(status) ? status : "draft";
  const branchId = branch_id || branch;
  if (branchId) {
    if (!isUuid(branchId)) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
    }
    if (!(await branchBelongsToRestaurant(restaurantId, branchId.trim()))) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
    }
  }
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
      `INSERT INTO purchase_orders (restaurant_id, supplier, status, notes, created_by, branch_id)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, status, created_at`,
      [restaurantId, supplier ? String(supplier).trim() : null, poStatus, notes ? String(notes).trim() : null, req.user ? req.user.sub : null, branchId ? branchId.trim() : null]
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
    handleError(res, err, req);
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
      const outstanding = Number(row.quantity) - Number(row.received_quantity);
      const qty = typeof it.received_quantity === "number" && it.received_quantity > 0 ? it.received_quantity : outstanding;
      if (qty <= 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: { code: "validation_error", message: "received_quantity must be positive" } });
      }
      // Receiving more than was ordered would inflate stock and the payables.
      if (qty > outstanding + 0.000001) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: {
            code: "over_receipt",
            message: `received ${qty} but only ${outstanding} is still outstanding`,
          },
        });
      }

      // update received qty
      await client.query(
        "UPDATE purchase_order_items SET received_quantity = received_quantity + $1, expiry_date = COALESCE($2, expiry_date), batch_no = COALESCE($3, batch_no) WHERE id = $4",
        [qty, it.expiry_date || null, it.batch_no ? String(it.batch_no).trim() : null, row.id]
      );

      // update inventory stock
      const inv = await client.query(
        "SELECT quantity, branch_id FROM inventory_items WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
        [row.inventory_item_id, restaurantId]
      );
      const newQty = Number(inv.rows[0].quantity) + qty;
      await client.query(
        "UPDATE inventory_items SET quantity = $1, expiry_date = COALESCE($2, expiry_date), batch_no = COALESCE($3, batch_no), unit_cost = COALESCE($4, unit_cost) WHERE id = $5",
        [newQty, it.expiry_date || row.expiry_date || null, it.batch_no ? String(it.batch_no).trim() : row.batch_no, it.unit_cost != null ? it.unit_cost : null, row.inventory_item_id]
      );

      // record transaction
      await client.query(
        `INSERT INTO inventory_transactions (restaurant_id, inventory_item_id, type, qty_change, qty_after, unit_cost, staff_id, note, idempotency_key, branch_id)
         VALUES ($1, $2, 'purchase', $3, $4, $5, $6, $7, $8, $9)`,
        [
          restaurantId,
          row.inventory_item_id,
          qty,
          newQty,
          it.unit_cost != null ? it.unit_cost : row.unit_cost,
          req.user ? req.user.sub : null,
          `PO receive ${id}`,
          crypto.randomUUID(),
          inv.rows[0].branch_id,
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
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

/* M14: create inventory item with optional branch scoping */
async function createInventoryItem(req, res) {
  const restaurantId = req.restaurant_id;
  const { name, sku, unit, quantity, min_quantity, unit_cost, yield_pct, purchase_unit, conversion_factor, supplier, branch_id, branch, expiry_date, batch_no, reorder_point, reorder_qty } = req.body || {};
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: { code: "validation_error", message: "name is required" } });
  }
  const branchId = branch_id || branch;
  if (branchId) {
    if (!isUuid(branchId)) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
    }
    if (!(await branchBelongsToRestaurant(restaurantId, branchId.trim()))) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
    }
  }
  const allowedUnits = new Set(["kg", "g", "l", "ml", "pcs"]);
  const normalizedUnit =
    unit == null || unit === "" ? null : String(unit).trim();
  if (normalizedUnit != null && !allowedUnits.has(normalizedUnit)) {
    return res.status(400).json({ error: { code: "validation_error", message: "unit must be one of: kg, g, l, ml, pcs" } });
  }
  if (typeof quantity === "number" && (quantity < 0 || !Number.isFinite(quantity))) {
    return res.status(400).json({ error: { code: "validation_error", message: "quantity must be a non-negative number" } });
  }
  if (typeof min_quantity === "number" && (min_quantity < 0 || !Number.isFinite(min_quantity))) {
    return res.status(400).json({ error: { code: "validation_error", message: "min_quantity must be a non-negative number" } });
  }
  if (unit_cost != null && (typeof unit_cost !== "number" || unit_cost < 0 || !Number.isFinite(unit_cost))) {
    return res.status(400).json({ error: { code: "validation_error", message: "unit_cost must be a non-negative number" } });
  }
  if (yield_pct != null && (typeof yield_pct !== "number" || yield_pct <= 0 || yield_pct > 100 || !Number.isFinite(yield_pct))) {
    return res.status(400).json({ error: { code: "validation_error", message: "yield_pct must be between 1 and 100" } });
  }
  const allowedPurchaseUnits = new Set(["kg", "g", "l", "ml", "pcs"]);
  const normalizedPurchaseUnit =
    purchase_unit == null || purchase_unit === "" ? null : String(purchase_unit).trim();
  if (normalizedPurchaseUnit != null && !allowedPurchaseUnits.has(normalizedPurchaseUnit)) {
    return res.status(400).json({ error: { code: "validation_error", message: "purchase_unit must be one of: kg, g, l, ml, pcs" } });
  }
  if (conversion_factor != null && (typeof conversion_factor !== "number" || conversion_factor <= 0 || !Number.isFinite(conversion_factor))) {
    return res.status(400).json({ error: { code: "validation_error", message: "conversion_factor must be a positive number" } });
  }
  if (typeof reorder_point === "number" && (reorder_point < 0 || !Number.isFinite(reorder_point))) {
    return res.status(400).json({ error: { code: "validation_error", message: "reorder_point must be a non-negative number" } });
  }
  if (typeof reorder_qty === "number" && (reorder_qty < 0 || !Number.isFinite(reorder_qty))) {
    return res.status(400).json({ error: { code: "validation_error", message: "reorder_qty must be a non-negative number" } });
  }
  try {
    const result = await pool.query(
      `INSERT INTO inventory_items (restaurant_id, name, sku, unit, quantity, min_quantity, unit_cost, yield_pct, purchase_unit, conversion_factor, supplier, branch_id, expiry_date, batch_no, reorder_point, reorder_qty)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       RETURNING id, name, sku, unit, quantity AS current_stock, min_quantity AS minimum_stock, branch_id, created_at`,
      [
        restaurantId,
        String(name).trim(),
        sku ? String(sku).trim() : null,
        normalizedUnit || "pcs",
        typeof quantity === "number" ? quantity : 0,
        typeof min_quantity === "number" ? min_quantity : 0,
        unit_cost != null ? unit_cost : null,
        typeof yield_pct === "number" ? yield_pct : 100,
        normalizedPurchaseUnit || (normalizedUnit || "pcs"),
        typeof conversion_factor === "number" ? conversion_factor : 1,
        supplier ? String(supplier).trim() : null,
        branchId ? branchId.trim() : null,
        expiry_date || null,
        batch_no ? String(batch_no).trim() : null,
        typeof reorder_point === "number" ? reorder_point : 0,
        typeof reorder_qty === "number" ? reorder_qty : 0,
      ]
    );
    res.status(201).json({ item: result.rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: { code: "conflict", message: "sku already exists for this restaurant" } });
    }
    handleError(res, err, req);
  }
}

function pickBranchId(body, ...keys) {
  for (const k of keys) {
    if (body && body[k] != null && body[k] !== "") return body[k];
  }
  return null;
}

function pickItemId(it) {
  return it.inventory_item_id || it.item_id || it.id || it.source_item_id || it.source_item;
}

const TRANSFER_SELECT = `SELECT t.id, t.restaurant_id, t.from_branch_id, t.to_branch_id, t.status, t.notes,
              t.created_by, t.created_at, t.updated_at, t.received_at,
              COALESCE((SELECT json_agg(json_build_object(
                'id', i.id,
                'inventory_item_id', i.inventory_item_id,
                'to_inventory_item_id', i.to_inventory_item_id,
                'item_name', i.item_name,
                'quantity', i.quantity,
                'unit_cost', i.unit_cost
              )) FROM inventory_transfer_items i WHERE i.transfer_id = t.id), '[]'::json) AS items
         FROM inventory_transfers t`;

async function listInventoryTransfers(req, res) {
  const restaurantId = req.restaurant_id;
  try {
    const result = await pool.query(
      `${TRANSFER_SELECT} WHERE t.restaurant_id = $1 ORDER BY t.created_at DESC`,
      [restaurantId]
    );
    res.json({ transfers: result.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function getInventoryTransfer(req, res) {
  const restaurantId = req.restaurant_id;
  const { id } = req.params;
  if (!isUuid(id)) return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  try {
    const result = await pool.query(
      `${TRANSFER_SELECT} WHERE t.id = $1 AND t.restaurant_id = $2`,
      [id.trim(), restaurantId]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: { code: "not_found", message: "transfer not found" } });
    res.json({ transfer: result.rows[0] });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function createInventoryTransfer(req, res) {
  const restaurantId = req.restaurant_id;
  const body = req.body || {};
  const fromBranchId = pickBranchId(body, "from_branch_id", "from_branch", "source_branch_id", "fromBranchId", "source_branch");
  const toBranchId = pickBranchId(body, "to_branch_id", "to_branch", "destination_branch_id", "toBranchId", "destination_branch");
  const items = Array.isArray(body.items) ? body.items : (Array.isArray(body.lines) ? body.lines : []);
  const status = body.status && ["draft", "in_transit", "received", "completed"].includes(body.status) ? body.status : "completed";
  const notes = body.notes;

  if (!fromBranchId || !toBranchId) {
    return res.status(400).json({ error: { code: "validation_error", message: "from_branch_id and to_branch_id are required" } });
  }
  if (!isUuid(fromBranchId) || !isUuid(toBranchId)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch id" } });
  }
  if (String(fromBranchId).trim() === String(toBranchId).trim()) {
    return res.status(400).json({ error: { code: "validation_error", message: "source and destination branches must differ" } });
  }
  if (!(await branchBelongsToRestaurant(restaurantId, fromBranchId.trim()))) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid from branch for this restaurant" } });
  }
  if (!(await branchBelongsToRestaurant(restaurantId, toBranchId.trim()))) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid to branch for this restaurant" } });
  }
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: { code: "validation_error", message: "items (non-empty array) are required" } });
  }
  for (const it of items) {
    const iid = pickItemId(it);
    const q = it.quantity != null ? it.quantity : it.qty;
    if (!isUuid(iid)) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid inventory_item_id" } });
    }
    if (typeof q !== "number" || !Number.isFinite(q) || q <= 0) {
      return res.status(400).json({ error: { code: "validation_error", message: "quantity must be a positive number" } });
    }
  }

  const immediate = status === "completed" || status === "received";

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const tr = await client.query(
      `INSERT INTO inventory_transfers (restaurant_id, from_branch_id, to_branch_id, status, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, status, created_at`,
      [restaurantId, fromBranchId.trim(), toBranchId.trim(), status, notes ? String(notes).trim() : null, req.user ? req.user.sub : null]
    );
    const transferId = tr.rows[0].id;
    const createdItems = [];

    for (const it of items) {
      const sourceItemId = pickItemId(it).trim();
      const qty = it.quantity != null ? it.quantity : it.qty;
      const src = await client.query(
        "SELECT id, name, unit, quantity, unit_cost, branch_id FROM inventory_items WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
        [sourceItemId, restaurantId]
      );
      if (src.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: { code: "not_found", message: "inventory item not found" } });
      }
      const srcRow = src.rows[0];
      // The source item must actually live in the source branch (a
      // restaurant-wide item has no branch and is allowed from any branch).
      if (srcRow.branch_id && String(srcRow.branch_id) !== String(fromBranchId).trim()) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: { code: "validation_error", message: "source item does not belong to the from branch" },
        });
      }
      if (immediate && Number(srcRow.quantity) < qty) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: { code: "validation_error", message: "insufficient stock for transfer" } });
      }

      // resolve destination item
      let destItemId = it.to_inventory_item_id || it.destination_item_id || it.to_item_id || null;
      if (destItemId) {
        if (!isUuid(destItemId)) {
          await client.query("ROLLBACK");
          return res.status(400).json({ error: { code: "validation_error", message: "invalid destination item id" } });
        }
        const destChk = await client.query(
          "SELECT id FROM inventory_items WHERE id = $1 AND restaurant_id = $2 AND (branch_id IS NULL OR branch_id = $3)",
          [destItemId.trim(), restaurantId, toBranchId.trim()]
        );
        if (destChk.rows.length === 0) {
          await client.query("ROLLBACK");
          return res.status(404).json({ error: { code: "not_found", message: "destination inventory item not found" } });
        }
        destItemId = destItemId.trim();
      } else {
        destItemId = await findOrCreateDestinationItem(client, restaurantId, srcRow, toBranchId.trim());
      }

      const itemInsert = await client.query(
        `INSERT INTO inventory_transfer_items (transfer_id, inventory_item_id, to_inventory_item_id, item_name, item_unit, quantity, unit_cost)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [transferId, sourceItemId, destItemId, srcRow.name, srcRow.unit, qty, it.unit_cost != null ? it.unit_cost : srcRow.unit_cost]
      );
      createdItems.push({
        id: itemInsert.rows[0].id,
        inventory_item_id: sourceItemId,
        to_inventory_item_id: destItemId,
        item_name: srcRow.name,
        quantity: qty,
        unit_cost: it.unit_cost != null ? it.unit_cost : srcRow.unit_cost,
      });

      if (immediate) {
        const srcNew = Number(srcRow.quantity) - qty;
        await client.query("UPDATE inventory_items SET quantity = $1 WHERE id = $2", [srcNew, sourceItemId]);
        const destCur = await client.query("SELECT quantity, branch_id FROM inventory_items WHERE id = $1 FOR UPDATE", [destItemId]);
        const destNew = Number(destCur.rows[0].quantity) + qty;
        await client.query("UPDATE inventory_items SET quantity = $1 WHERE id = $2", [destNew, destItemId]);

        await recordTransferMovement(client, {
          restaurantId,
          itemId: sourceItemId,
          qtyChange: -qty,
          qtyAfter: srcNew,
          unitCost: srcRow.unit_cost,
          staffId: req.user ? req.user.sub : null,
          note: `Transfer ${transferId} out`,
          idempotencyKey: crypto.randomUUID(),
          branchId: srcRow.branch_id,
        });
        await recordTransferMovement(client, {
          restaurantId,
          itemId: destItemId,
          qtyChange: qty,
          qtyAfter: destNew,
          unitCost: srcRow.unit_cost,
          staffId: req.user ? req.user.sub : null,
          note: `Transfer ${transferId} in`,
          idempotencyKey: crypto.randomUUID(),
          branchId: toBranchId.trim(),
        });
      }
    }

    if (immediate) {
      await client.query(
        "UPDATE inventory_transfers SET status = 'completed', received_at = now(), updated_at = now() WHERE id = $1",
        [transferId]
      );
    }

    await client.query("COMMIT");
    const statusNow = immediate ? "completed" : status;
    res.status(201).json({
      transfer: {
        id: transferId,
        status: statusNow,
        from_branch_id: fromBranchId.trim(),
        to_branch_id: toBranchId.trim(),
        notes: notes ? String(notes).trim() : null,
        created_at: tr.rows[0].created_at,
      },
      items: createdItems,
      item_count: createdItems.length,
    });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

async function receiveInventoryTransfer(req, res) {
  const restaurantId = req.restaurant_id;
  const { id } = req.params;
  if (!isUuid(id)) return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const tr = await client.query(
      "SELECT id, status, from_branch_id, to_branch_id FROM inventory_transfers WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
      [id.trim(), restaurantId]
    );
    if (tr.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "transfer not found" } });
    }
    const transfer = tr.rows[0];
    if (transfer.status === "completed" || transfer.status === "received" || transfer.status === "cancelled") {
      await client.query("ROLLBACK");
      return res.status(200).json({ message: "transfer already " + transfer.status, transfer: { id: transfer.id, status: transfer.status } });
    }
    const items = await client.query(
      "SELECT id, inventory_item_id, to_inventory_item_id, quantity, item_name, item_unit, unit_cost FROM inventory_transfer_items WHERE transfer_id = $1",
      [id.trim()]
    );
    for (const it of items.rows) {
      const src = await client.query(
        "SELECT id, name, unit, quantity, unit_cost, branch_id FROM inventory_items WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
        [it.inventory_item_id, restaurantId]
      );
      if (src.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: { code: "not_found", message: "source inventory item not found" } });
      }
      const srcRow = src.rows[0];
      const qty = Number(it.quantity);
      if (Number(srcRow.quantity) < qty) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: { code: "validation_error", message: "insufficient stock for transfer" } });
      }
      const srcNew = Number(srcRow.quantity) - qty;
      await client.query("UPDATE inventory_items SET quantity = $1 WHERE id = $2", [srcNew, it.inventory_item_id]);

      let destId = it.to_inventory_item_id;
      if (!destId) {
        destId = await findOrCreateDestinationItem(client, restaurantId, srcRow, transfer.to_branch_id);
      }
      const destCur = await client.query("SELECT quantity FROM inventory_items WHERE id = $1 FOR UPDATE", [destId]);
      const destNew = Number(destCur.rows[0].quantity) + qty;
      await client.query("UPDATE inventory_items SET quantity = $1 WHERE id = $2", [destNew, destId]);
      await client.query("UPDATE inventory_transfer_items SET to_inventory_item_id = $1 WHERE id = $2", [destId, it.id]);

      await recordTransferMovement(client, {
        restaurantId,
        itemId: it.inventory_item_id,
        qtyChange: -qty,
        qtyAfter: srcNew,
        unitCost: srcRow.unit_cost,
        staffId: req.user ? req.user.sub : null,
        note: `Transfer ${id} out`,
        idempotencyKey: crypto.randomUUID(),
        branchId: srcRow.branch_id,
      });
      await recordTransferMovement(client, {
        restaurantId,
        itemId: destId,
        qtyChange: qty,
        qtyAfter: destNew,
        unitCost: srcRow.unit_cost,
        staffId: req.user ? req.user.sub : null,
        note: `Transfer ${id} in`,
        idempotencyKey: crypto.randomUUID(),
        branchId: transfer.to_branch_id,
      });
    }
    await client.query(
      "UPDATE inventory_transfers SET status = 'completed', received_at = now(), updated_at = now() WHERE id = $1",
      [id.trim()]
    );
    await client.query("COMMIT");
    res.json({ message: "transfer received", transfer: { id: id.trim(), status: "completed" } });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

async function cancelInventoryTransfer(req, res) {
  const restaurantId = req.restaurant_id;
  const { id } = req.params;
  if (!isUuid(id)) return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  try {
    const result = await pool.query(
      "SELECT id, status FROM inventory_transfers WHERE id = $1 AND restaurant_id = $2",
      [id.trim(), restaurantId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "transfer not found" } });
    }
    const transfer = result.rows[0];
    if (transfer.status === "cancelled") {
      return res.status(200).json({ message: "transfer already cancelled", transfer: { id: transfer.id, status: transfer.status } });
    }
    if (transfer.status === "completed" || transfer.status === "received") {
      return res.status(409).json({ error: { code: "conflict", message: "cannot cancel a completed transfer" } });
    }
    const upd = await pool.query(
      "UPDATE inventory_transfers SET status = 'cancelled', updated_at = now() WHERE id = $1 AND restaurant_id = $2 RETURNING id, status, updated_at",
      [id.trim(), restaurantId]
    );
    res.json({ message: "transfer cancelled", transfer: upd.rows[0] });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function updateInventoryItem(req, res) {
  const restaurantId = req.restaurant_id;
  const id = String(req.params.id || "").trim();
  if (!isUuid(id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  }
  const { unit_cost, yield_pct, purchase_unit, conversion_factor } = req.body || {};
  if (unit_cost != null && (typeof unit_cost !== "number" || unit_cost < 0 || !Number.isFinite(unit_cost))) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid unit_cost" } });
  }
  if (yield_pct != null && (typeof yield_pct !== "number" || yield_pct <= 0 || yield_pct > 100 || !Number.isFinite(yield_pct))) {
    return res.status(400).json({ error: { code: "validation_error", message: "yield_pct must be between 1 and 100" } });
  }
  const allowedUnits = new Set(["kg", "g", "l", "ml", "pcs"]);
  const normalizedPurchaseUnit =
    purchase_unit == null || purchase_unit === "" ? null : String(purchase_unit).trim();
  if (normalizedPurchaseUnit != null && !allowedUnits.has(normalizedPurchaseUnit)) {
    return res.status(400).json({ error: { code: "validation_error", message: "purchase_unit must be one of: kg, g, l, ml, pcs" } });
  }
  if (conversion_factor != null && (typeof conversion_factor !== "number" || conversion_factor <= 0 || !Number.isFinite(conversion_factor))) {
    return res.status(400).json({ error: { code: "validation_error", message: "conversion_factor must be a positive number" } });
  }
  try {
    const existing = await pool.query(
      "SELECT id, quantity FROM inventory_items WHERE id = $1 AND restaurant_id = $2 AND is_active = TRUE",
      [id, restaurantId]
    );
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "inventory item not found" } });
    }
    const stock = Number(existing.rows[0].quantity);
    if (stock > 0 && (purchase_unit !== undefined || conversion_factor !== undefined)) {
      return res.status(409).json({ error: { code: "conflict", message: "cannot change purchase_unit or conversion_factor while stock exists" } });
    }
    const sets = [];
    const params = [];
    if (unit_cost !== undefined) {
      params.push(unit_cost != null ? unit_cost : null);
      sets.push(`unit_cost = $${params.length}`);
    }
    if (yield_pct !== undefined) {
      params.push(yield_pct != null ? yield_pct : 100);
      sets.push(`yield_pct = $${params.length}`);
    }
    if (purchase_unit !== undefined) {
      params.push(normalizedPurchaseUnit);
      sets.push(`purchase_unit = $${params.length}`);
    }
    if (conversion_factor !== undefined) {
      params.push(conversion_factor != null ? conversion_factor : 1);
      sets.push(`conversion_factor = $${params.length}`);
    }
    if (sets.length === 0) {
      return res.json({ ok: true });
    }
    params.push(id);
    await pool.query(`UPDATE inventory_items SET ${sets.join(", ")} WHERE id = $${params.length}`, params);
    res.json({ ok: true });
  } catch (err) {
    handleError(res, err, req);
  }
}

/**
 * GET /api/inventory/supplier-performance - aggregate PO history per supplier
 */
async function supplierPerformance(req, res) {
  const restaurantId = req.restaurant_id;
  try {
    const result = await pool.query(
      `SELECT s.supplier,
              s.po_count,
              s.received_count,
              s.total_cost,
              s.first_po_at,
              s.last_po_at,
              COALESCE((
                SELECT json_agg(t ORDER BY t.date, t.item_name)
                  FROM (
                    SELECT po2.created_at::date AS date,
                           i2.name AS item_name,
                           AVG(poi2.unit_cost)::numeric AS avg_unit_cost,
                           SUM(poi2.quantity) AS qty
                      FROM purchase_orders po2
                      JOIN purchase_order_items poi2 ON poi2.purchase_order_id = po2.id
                      JOIN inventory_items i2 ON i2.id = poi2.inventory_item_id
                     WHERE po2.restaurant_id = $1 AND po2.supplier = s.supplier
                     GROUP BY po2.created_at::date, i2.name
                  ) t
              ), '[]'::json) AS price_trend
         FROM (
           SELECT po.supplier,
                  COUNT(DISTINCT po.id)::int AS po_count,
                  COUNT(DISTINCT po.id) FILTER (WHERE po.status = 'received')::int AS received_count,
                  COALESCE(SUM(poi.quantity * COALESCE(poi.unit_cost, 0)), 0) AS total_cost,
                  MIN(po.created_at) AS first_po_at,
                  MAX(po.created_at) AS last_po_at
             FROM purchase_orders po
             LEFT JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
            WHERE po.restaurant_id = $1 AND po.supplier IS NOT NULL
            GROUP BY po.supplier
         ) s
        ORDER BY s.supplier`,
      [restaurantId]
    );
    const suppliers = result.rows.map((s) => ({
      supplier: s.supplier,
      po_count: s.po_count,
      received_count: s.received_count,
      total_cost: Number(s.total_cost),
      first_po_at: s.first_po_at,
      last_po_at: s.last_po_at,
      received_pct: s.po_count > 0 ? Math.round((s.received_count / s.po_count) * 100) : 0,
      price_trend: Array.isArray(s.price_trend) ? s.price_trend.map((t) => ({
        date: String(t.date).slice(0, 10),
        item_name: t.item_name,
        avg_unit_cost: t.avg_unit_cost != null ? Number(t.avg_unit_cost) : null,
        qty: Number(t.qty),
      })) : [],
    }));
    res.json({ suppliers });
  } catch (err) {
    handleError(res, err, req);
  }
}

/**
 * Internal: create draft POs for low-stock items, grouped by supplier.
 * Idempotent: skips suppliers that already have an open (draft/ordered) PO
 * created within the last 24 hours.
 */
async function createReorderDrafts(restaurantId) {
  const items = await pool.query(
    `SELECT id, reorder_point, reorder_qty, supplier, branch_id, unit_cost
       FROM inventory_items
      WHERE restaurant_id = $1 AND is_active = TRUE
        AND reorder_point > 0 AND quantity <= reorder_point`,
    [restaurantId]
  );
  const groups = new Map();
  for (const it of items.rows) {
    const key = it.supplier || "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }
  const created = [];
  for (const [supplier, its] of groups) {
    const sup = supplier || null;
    const existing = await pool.query(
      `SELECT id FROM purchase_orders
        WHERE restaurant_id = $1 AND supplier IS NOT DISTINCT FROM $2
          AND status IN ('draft','ordered')
          AND created_at > now() - interval '24 hours'`,
      [restaurantId, sup]
    );
    if (existing.rows.length > 0) continue;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const po = await client.query(
        `INSERT INTO purchase_orders (restaurant_id, supplier, status, notes, created_by, branch_id)
         VALUES ($1, $2, 'draft', $3, NULL, $4) RETURNING id`,
        [restaurantId, sup, "Auto reorder", its[0].branch_id]
      );
      const poId = po.rows[0].id;
      for (const it of its) {
        const qty = Number(it.reorder_qty) > 0 ? Number(it.reorder_qty) : Number(it.reorder_point);
        await client.query(
          `INSERT INTO purchase_order_items (purchase_order_id, inventory_item_id, quantity, unit_cost)
           VALUES ($1, $2, $3, $4)`,
          [poId, it.id, qty, it.unit_cost]
        );
      }
      await client.query("COMMIT");
      created.push({ id: poId, supplier: sup, item_count: its.length });
    } catch (e) {
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  }
  return created;
}

async function runReorderCheck(req, res) {
  try {
    const created = await createReorderDrafts(req.restaurant_id);
    res.json({ created });
  } catch (err) {
    handleError(res, err, req);
  }
}

/**
 * GET /api/inventory/forecast - estimated days of stock per item
 */
async function inventoryForecast(req, res) {
  const restaurantId = req.restaurant_id;
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
  try {
    const result = await pool.query(
      `SELECT i.id, i.name, i.unit, i.quantity AS current_stock,
              COALESCE(u.avg_daily_usage, 0) AS avg_daily_usage
         FROM inventory_items i
         LEFT JOIN (
           SELECT inventory_item_id,
                  COALESCE(SUM(ABS(qty_change)), 0) / $2::numeric AS avg_daily_usage
             FROM inventory_transactions
            WHERE restaurant_id = $1
              AND type = 'usage'
              AND created_at >= now() - ($2 || ' days')::interval
            GROUP BY inventory_item_id
         ) u ON u.inventory_item_id = i.id
        WHERE i.restaurant_id = $1 AND i.is_active = TRUE
        ORDER BY i.name`,
      [restaurantId, days]
    );
    const items = result.rows.map((r) => {
      const usage = Number(r.avg_daily_usage);
      const stock = Number(r.current_stock);
      const daysRemaining = usage > 0 ? Math.round((stock / usage) * 10) / 10 : null;
      return {
        id: r.id,
        name: r.name,
        unit: r.unit,
        current_stock: stock,
        avg_daily_usage: usage,
        days_remaining: daysRemaining,
      };
    });
    res.json({ days, items });
  } catch (err) {
    handleError(res, err, req);
  }
}

module.exports = {
  updateInventoryItem,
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
  createInventoryItem,
  listInventoryTransfers,
  getInventoryTransfer,
  createInventoryTransfer,
  receiveInventoryTransfer,
  cancelInventoryTransfer,
  supplierPerformance,
  runReorderCheck,
  createReorderDrafts,
  inventoryForecast,
};

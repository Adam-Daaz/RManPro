"use strict";

const { handleError } = require("../lib/http-error");

const crypto = require("node:crypto");
const { pool } = require("../db/pool");
const { systemPool } = require("../db/system-pool");
const { runWithTenant } = require("../db/tenant-context");
const {
  supplierIdForName,
  recordSupplierPrice,
} = require("./suppliers");
const { notifyLowStock } = require("../services/alerts");

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u;
const TX_TYPES = new Set([
  "purchase",
  "usage",
  "waste",
  "adjustment",
  "refund_in",
  "count",
  "transfer",
  "opening",
]);

function isUuid(v) {
  return typeof v === "string" && UUID_RE.test(v.trim());
}

function httpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function sendError(res, req, err) {
  if (err && err.status) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message } });
  }
  return handleError(res, err, req);
}

async function branchBelongsToRestaurant(restaurantId, branchId, client) {
  if (!branchId) return true;
  const q = client || pool;
  const result = await q.query(
    "SELECT 1 FROM branches WHERE id = $1 AND restaurant_id = $2",
    [branchId, restaurantId]
  );
  return result.rows.length > 0;
}

/** Count recipe and usage references for one item in one restaurant. */
async function countItemUsage(q, restaurantId, itemId) {
  const result = await q.query(
    `SELECT (SELECT COUNT(*)::int FROM inventory_usage WHERE inventory_item_id = $1 AND restaurant_id = $2)
          + (SELECT COUNT(*)::int FROM recipe_lines WHERE material_id = $1 AND restaurant_id = $2) AS c`,
    [itemId, restaurantId]
  );
  return result.rows[0].c;
}

/**
 * Branch for a movement: the explicit branch, else the staff member's branch,
 * else the restaurant default branch. A movement always has a branch.
 */
async function resolveBranchId(restaurantId, rawBranchId, req, client) {
  const q = client || pool;
  if (rawBranchId != null && rawBranchId !== "") {
    if (!isUuid(rawBranchId)) {
      throw httpError(400, "validation_error", "invalid branch_id");
    }
    const id = rawBranchId.trim();
    if (!(await branchBelongsToRestaurant(restaurantId, id, q))) {
      throw httpError(400, "validation_error", "invalid branch for this restaurant");
    }
    return id;
  }
  if (req && req.user && req.user.sub) {
    const staff = await q.query(
      "SELECT branch_id FROM staff WHERE id = $1 AND restaurant_id = $2",
      [req.user.sub, restaurantId]
    );
    if (staff.rows.length > 0 && staff.rows[0].branch_id) {
      const b = await q.query(
        "SELECT id FROM branches WHERE id = $1 AND restaurant_id = $2",
        [staff.rows[0].branch_id, restaurantId]
      );
      if (b.rows.length > 0) return b.rows[0].id;
    }
  }
  const def = await q.query("SELECT inventory_default_branch_id($1) AS id", [restaurantId]);
  return def.rows[0].id;
}

/** The movement type decides the direction; adjustment/transfer/count stay signed. */
function directionQty(type, raw) {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw === 0) {
    throw httpError(400, "validation_error", "qty_change must be a non-zero number");
  }
  if (type === "purchase" || type === "refund_in" || type === "opening") {
    return Math.abs(raw);
  }
  if (type === "usage" || type === "waste") {
    return -Math.abs(raw);
  }
  return raw;
}

async function lockStock(client, restaurantId, itemId, branchId) {
  // The primary key is (restaurant_id, inventory_item_id, branch_id)
  // (database/91_inventory_stock_restaurant_key.sql).
  await client.query(
    `INSERT INTO inventory_stock (restaurant_id, inventory_item_id, branch_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (restaurant_id, inventory_item_id, branch_id) DO NOTHING`,
    [restaurantId, itemId, branchId]
  );
  const result = await client.query(
    `SELECT quantity, min_quantity
       FROM inventory_stock
      WHERE restaurant_id = $1 AND inventory_item_id = $2 AND branch_id = $3
      FOR UPDATE`,
    [restaurantId, itemId, branchId]
  );
  return result.rows[0];
}

/**
 * Create a new lot (batch) for an inbound quantity.
 */
async function createLot(client, opts) {
  const {
    restaurantId,
    itemId,
    branchId,
    qty,
    expiry = null,
    batch = null,
    unitCost = null,
    poItemId = null,
  } = opts;
  if (!qty || qty <= 0) return;
  let m = {};
  if (expiry == null || batch == null || unitCost == null) {
    const meta = await client.query(
      "SELECT expiry_date, batch_no, unit_cost FROM inventory_items WHERE id = $1 AND restaurant_id = $2",
      [itemId, restaurantId]
    );
    m = meta.rows[0] || {};
  }
  await client.query(
    `INSERT INTO inventory_lots
       (restaurant_id, inventory_item_id, branch_id, batch_no, expiry_date,
        received_qty, remaining_qty, unit_cost, purchase_order_item_id)
     VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8)`,
    [
      restaurantId,
      itemId,
      branchId,
      batch != null ? batch : m.batch_no || null,
      expiry != null ? expiry : m.expiry_date || null,
      qty,
      unitCost != null ? unitCost : m.unit_cost || null,
      poItemId,
    ]
  );
}

/**
 * Consume lots FIFO by expiry for an outbound quantity. Returns consumed batches.
 */
async function consumeLotsFifo(client, restaurantId, itemId, branchId, qty) {
  const consumed = [];
  if (!qty || qty <= 0) return consumed;
  let need = qty;
  const lots = await client.query(
    `SELECT id, batch_no, expiry_date, unit_cost, remaining_qty
       FROM inventory_lots
      WHERE inventory_item_id = $1 AND branch_id = $2 AND restaurant_id = $3 AND remaining_qty > 0
      ORDER BY expiry_date ASC NULLS LAST, created_at ASC
      FOR UPDATE`,
    [itemId, branchId, restaurantId]
  );
  for (const lot of lots.rows) {
    if (need <= 0) break;
    const take = Math.min(Number(lot.remaining_qty), need);
    await client.query(
      `UPDATE inventory_lots SET remaining_qty = remaining_qty - $1, updated_at = now()
        WHERE id = $2 AND restaurant_id = $3`,
      [take, lot.id, restaurantId]
    );
    consumed.push({
      batch_no: lot.batch_no,
      expiry_date: lot.expiry_date,
      unit_cost: lot.unit_cost,
      qty: take,
    });
    need -= take;
  }
  // If stock existed but no lots covered it, nothing to consume; caller keeps
  // aggregate behaviour. Synthetic consumption is intentionally not created.
  return consumed;
}

/**
 * Move `qty` of an item between branches preserving lot expiry/batch.
 */
async function transferLots(client, opts) {
  const {
    restaurantId,
    itemId,
    fromBranch,
    toBranch,
    qty,
    unitCost = null,
    staffId = null,
    transferId = null,
    noteOut = null,
    noteIn = null,
  } = opts;
  if (!(qty > 0)) return;
  const consumed = await consumeLotsFifo(client, restaurantId, itemId, fromBranch, qty);
  const srcAfter = await client.query(
    "SELECT inventory_apply_stock_delta($1, $2, $3) AS q",
    [itemId, fromBranch, -qty]
  );
  const dstAfter = await client.query(
    "SELECT inventory_apply_stock_delta($1, $2, $3) AS q",
    [itemId, toBranch, qty]
  );
  if (consumed.length === 0) {
    await createLot(client, {
      restaurantId,
      itemId,
      branchId: toBranch,
      qty,
      unitCost,
    });
  } else {
    for (const c of consumed) {
      await createLot(client, {
        restaurantId,
        itemId,
        branchId: toBranch,
        qty: c.qty,
        expiry: c.expiry_date,
        batch: c.batch_no,
        unitCost: c.unit_cost != null ? c.unit_cost : unitCost,
      });
    }
  }
  const srcVal = Number(srcAfter.rows[0].q);
  const dstVal = Number(dstAfter.rows[0].q);
  await client.query(
    `INSERT INTO inventory_transactions
       (restaurant_id, inventory_item_id, type, qty_change, qty_after, unit_cost,
        staff_id, note, branch_id, transfer_id)
     VALUES ($1, $2, 'transfer', $3, $4, $5, $6, $7, $8, $9)`,
    [restaurantId, itemId, -qty, srcVal, unitCost, staffId, noteOut, fromBranch, transferId]
  );
  await client.query(
    `INSERT INTO inventory_transactions
       (restaurant_id, inventory_item_id, type, qty_change, qty_after, unit_cost,
        staff_id, note, branch_id, transfer_id)
     VALUES ($1, $2, 'transfer', $3, $4, $5, $6, $7, $8, $9)`,
    [restaurantId, itemId, qty, dstVal, unitCost, staffId, noteIn, toBranch, transferId]
  );
}

/**
 * Expire all lots whose expiry_date is in the past for a restaurant/branch.
 * Returns { expired_lots, wasted_quantity }.
 */
async function expireExpiredLots(client, restaurantId, branchId, staffId) {
  const params = [restaurantId];
  let where = `WHERE l.restaurant_id = $1 AND l.remaining_qty > 0 AND l.expiry_date IS NOT NULL AND l.expiry_date < CURRENT_DATE`;
  if (branchId) {
    params.push(branchId);
    where += ` AND l.branch_id = $${params.length}`;
  }
  const expired = await client.query(
    `SELECT l.id, l.inventory_item_id, l.branch_id, l.remaining_qty, l.unit_cost
       FROM inventory_lots l
      ${where}
      FOR UPDATE`,
    params
  );
  let wastedCount = 0;
  let wastedQty = 0;
  for (const lot of expired.rows) {
    const qty = Number(lot.remaining_qty);
    await client.query(
      `UPDATE inventory_stock SET quantity = quantity - $1, updated_at = now()
        WHERE restaurant_id = $2 AND inventory_item_id = $3 AND branch_id = $4`,
      [qty, restaurantId, lot.inventory_item_id, lot.branch_id]
    );
    await client.query(
      `UPDATE inventory_lots SET remaining_qty = 0, updated_at = now() WHERE id = $1 AND restaurant_id = $2`,
      [lot.id, restaurantId]
    );
    const stock = await client.query(
      `SELECT quantity FROM inventory_stock WHERE restaurant_id = $1 AND inventory_item_id = $2 AND branch_id = $3`,
      [restaurantId, lot.inventory_item_id, lot.branch_id]
    );
    const newQty = stock.rows.length ? Number(stock.rows[0].quantity) : 0;
    await client.query(
      `INSERT INTO inventory_transactions
         (restaurant_id, inventory_item_id, type, qty_change, qty_after, unit_cost, staff_id, note, branch_id)
       VALUES ($1, $2, 'waste', $3, $4, $5, $6, $7, $8)`,
      [restaurantId, lot.inventory_item_id, -qty, newQty, lot.unit_cost, staffId, `expired lot ${lot.id}`, lot.branch_id]
    );
    wastedCount += 1;
    wastedQty += qty;
  }
  return { expired_lots: wastedCount, wasted_quantity: wastedQty };
}

/**
 * Apply one movement to one branch stock row and write the movement log.
 * Returns the log row and the new branch balance.
 */
async function recordMovement(client, opts) {
  const {
    restaurantId,
    itemId,
    branchId,
    type,
    rawQty,
    unitCost = null,
    staffId = null,
    note = null,
    orderId = null,
    refundId = null,
    transferId = null,
    countId = null,
    idempotencyKey = null,
    allowNegative = false,
    lotExpiry = null,
    lotBatch = null,
    lotPoItemId = null,
  } = opts;

  const qty = directionQty(type, Number(rawQty));
  const stock = await lockStock(client, restaurantId, itemId, branchId);
  const newQty = Number(stock.quantity) + qty;
  if (!allowNegative && newQty < 0) {
    throw httpError(409, "insufficient_stock", `only ${Number(stock.quantity)} on hand`);
  }
      await client.query(
      `UPDATE inventory_stock
        SET quantity = $1, updated_at = now()
      WHERE inventory_item_id = $2 AND branch_id = $3 AND restaurant_id = $4`,
      [newQty, itemId, branchId, restaurantId]
    );

  // Lot (batch) tracking for FIFO consumption and expiry waste.
  if (qty > 0) {
    await createLot(client, {
      restaurantId,
      itemId,
      branchId,
      qty,
      expiry: lotExpiry,
      batch: lotBatch,
      unitCost,
      poItemId: lotPoItemId,
    });
  } else if (qty < 0) {
    await consumeLotsFifo(client, restaurantId, itemId, branchId, -qty);
  }

  const key = idempotencyKey || crypto.randomUUID();
  const tx = await client.query(
    `INSERT INTO inventory_transactions
       (restaurant_id, inventory_item_id, type, qty_change, qty_after, unit_cost,
        order_id, refund_id, staff_id, note, idempotency_key, branch_id,
        transfer_id, count_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     RETURNING id, restaurant_id, inventory_item_id, type, qty_change, qty_after,
               unit_cost, order_id, refund_id, staff_id, note, idempotency_key,
               branch_id, transfer_id, count_id, created_at`,
    [
      restaurantId,
      itemId,
      type,
      qty,
      newQty,
      unitCost,
      orderId,
      refundId,
      staffId,
      note,
      key,
      branchId,
      transferId,
      countId,
    ]
  );
  return {
    tx: tx.rows[0],
    quantity: newQty,
    minQuantity: Number(stock.min_quantity),
    qty,
  };
}

/**
 * GET /api/inventory - List inventory items with stock levels.
 * With branch_id: stock and minimum come from that branch's stock row.
 * Without: current_stock is the item total and stocks lists every branch.
 */
async function listInventory(req, res) {
  const restaurantId = req.restaurant_id;
  const branchId = req.query.branch_id || req.query.branch;
  let branch = null;
  if (branchId) {
    if (!isUuid(branchId)) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
    }
    if (!(await branchBelongsToRestaurant(restaurantId, branchId.trim()))) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
    }
    branch = branchId.trim();
  }

  await expireExpiredLots(pool, restaurantId, branch, null).catch(() => {});

  // Filters for raw-materials management.
  const status = req.query.status ? String(req.query.status).trim() : "";
  const materialType = req.query.material_type ? String(req.query.material_type).trim() : "";
  const categoryId = req.query.category_id ? String(req.query.category_id).trim() : "";
  const alert = req.query.alert ? String(req.query.alert).trim() : "";
  const search = (req.query.q || req.query.search) ? String(req.query.q || req.query.search).trim() : "";
  const sort = req.query.sort ? String(req.query.sort).trim() : "";
  const orderRaw = req.query.order ? String(req.query.order).trim() : "";
  const order = orderRaw === "desc" ? "DESC" : "ASC";

  // Validate filter values.
  if (status && status !== "all" && !["active", "archived", "suspended"].includes(status)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid status filter" } });
  }
  if (materialType && !["food", "packaging"].includes(materialType)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid material_type filter" } });
  }
  if (alert && !["low", "zero"].includes(alert)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid alert filter" } });
  }
  if (sort && !["name", "material_type", "category", "stock", "unit_cost", "usage_cost", "status"].includes(sort)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid sort field" } });
  }
  if (orderRaw && !["asc", "desc"].includes(orderRaw)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid order value" } });
  }

  const conditions = ["i.restaurant_id = $1"];
  const params = [restaurantId];
  if (status && status !== "all") {
    params.push(status);
    conditions.push(`i.status = $${params.length}`);
  } else if (!status) {
    conditions.push(`i.is_active = TRUE`);
  }
  if (materialType) {
    params.push(materialType);
    conditions.push(`i.material_type = $${params.length}`);
  }
  if (categoryId) {
    if (!isUuid(categoryId)) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid category_id" } });
    }
    params.push(categoryId);
    conditions.push(`i.category_id = $${params.length}`);
  }
  if (search) {
    params.push(`%${search}%`);
    conditions.push(`(i.name ILIKE $${params.length} OR COALESCE(i.sku, '') ILIKE $${params.length})`);
  }
  if (alert === "low") {
    conditions.push(`i.quantity <= i.min_quantity`);
  } else if (alert === "zero") {
    conditions.push(`i.quantity = 0`);
  }

  const where = "WHERE " + conditions.join(" AND ");
  const joinCat = "LEFT JOIN inventory_categories c ON c.id = i.category_id";

  const countResult = await pool.query(
    `SELECT COUNT(*)::int AS c FROM inventory_items i ${joinCat} ${where}`,
    params
  );
  const total = countResult.rows[0].c;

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

  const sortMap = {
    name: "i.name",
    material_type: "i.material_type",
    category: "c.name",
    stock: "i.quantity",
    unit_cost: "i.unit_cost",
    usage_cost: "(i.unit_cost / NULLIF(i.conversion_factor, 0) / NULLIF(i.yield_pct / 100.0, 0))",
    status: "i.status",
  };
  const sortCol = sortMap[sort] || "i.name";
  const orderBy = `ORDER BY ${sortCol} ${order}, i.name`;

  const stockJson = `COALESCE((
      SELECT json_agg(json_build_object(
        'branch_id', s.branch_id,
        'branch_name', b.name,
        'quantity', s.quantity,
        'min_quantity', s.min_quantity,
        'is_low', s.quantity <= s.min_quantity) ORDER BY b.name)
        FROM inventory_stock s
        JOIN branches b ON b.id = s.branch_id
       WHERE s.inventory_item_id = i.id
   ), '[]'::json) AS stocks`;

  let q;
  if (branch) {
    params.push(branch);
    q = `SELECT i.id, i.name, i.sku, i.unit, i.material_type, i.status,
                i.category_id, c.name AS category_name,
                COALESCE(s.quantity, 0) AS current_stock,
                COALESCE(s.min_quantity, 0) AS minimum_stock,
                $${params.length}::uuid AS branch_id,
                i.unit_cost, i.yield_pct, i.purchase_unit, i.pack_size, i.conversion_factor,
                i.supplier, i.estimated_monthly_usage, i.reorder_point, i.reorder_qty,
                (COALESCE(s.quantity, 0) <= COALESCE(s.min_quantity, 0)) AS is_low,
                ${stockJson}
           FROM inventory_items i
           ${joinCat}
           LEFT JOIN inventory_stock s
             ON s.inventory_item_id = i.id AND s.branch_id = $${params.length}
          ${where}
          ${orderBy}`;
  } else {
    q = `SELECT i.id, i.name, i.sku, i.unit, i.material_type, i.status,
                i.category_id, c.name AS category_name,
                i.quantity AS current_stock,
                i.min_quantity AS minimum_stock, i.branch_id, i.unit_cost,
                i.yield_pct, i.purchase_unit, i.pack_size, i.conversion_factor,
                i.supplier, i.estimated_monthly_usage, i.reorder_point, i.reorder_qty,
                (i.quantity <= i.min_quantity) AS is_low,
                ${stockJson}
           FROM inventory_items i
           ${joinCat}
          ${where}
          ${orderBy}`;
  }
  if (limit != null) {
    params.push(limit, offset);
    q += ` LIMIT $${params.length - 1} OFFSET $${params.length}`;
  }
  const result = await pool.query(q, params);

  const facetResult = await pool.query(
    `SELECT material_type, status, category_id, COUNT(*)::int AS c
       FROM inventory_items
      WHERE restaurant_id = $1
      GROUP BY material_type, status, category_id`,
    [restaurantId]
  );
  const facets = { type: {}, status: {}, categories: {} };
  for (const row of facetResult.rows) {
    if (row.material_type) {
      facets.type[row.material_type] = (facets.type[row.material_type] || 0) + row.c;
    }
    if (row.status) {
      facets.status[row.status] = (facets.status[row.status] || 0) + row.c;
    }
    if (row.category_id) {
      facets.categories[row.category_id] = (facets.categories[row.category_id] || 0) + row.c;
    }
  }

  res.json({ items: result.rows, total, limit: limit == null ? total : limit, offset, facets });
}

/**
 * GET /api/inventory/stock - Per-branch stock rows
 */
async function listStock(req, res) {
  const restaurantId = req.restaurant_id;
  const branchId = req.query.branch_id || req.query.branch;
  const itemId = req.query.item_id;
  if (branchId && !isUuid(branchId)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
  }
  if (branchId && !(await branchBelongsToRestaurant(restaurantId, branchId.trim()))) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
  }
  if (itemId && !isUuid(itemId)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid item_id" } });
  }
  await expireExpiredLots(pool, restaurantId, branchId ? branchId.trim() : null, null).catch(() => {});
  const params = [restaurantId];
  let where = "WHERE i.restaurant_id = $1 AND i.is_active";
  if (branchId) {
    params.push(branchId.trim());
    where += ` AND s.branch_id = $${params.length}`;
  }
  if (itemId) {
    params.push(itemId.trim());
    where += ` AND s.inventory_item_id = $${params.length}`;
  }
  const result = await pool.query(
    `SELECT s.inventory_item_id AS id, s.inventory_item_id, i.name, i.unit,
            i.unit_cost, s.branch_id, b.name AS branch_name,
            s.quantity AS current_stock, s.min_quantity AS minimum_stock,
            (s.quantity <= s.min_quantity) AS is_low, s.updated_at
       FROM inventory_stock s
       JOIN inventory_items i ON i.id = s.inventory_item_id AND i.restaurant_id = s.restaurant_id
       JOIN branches b ON b.id = s.branch_id
      ${where}
      ORDER BY i.name, b.name`,
    params
  );
  res.json({ stock: result.rows });
}

/**
 * PATCH /api/inventory/stock - Set the minimum (alert) level for one item in one branch
 */
async function updateStockSettings(req, res) {
  const restaurantId = req.restaurant_id;
  const { inventory_item_id, branch_id, item_id, branch, min_quantity } = req.body || {};
  const itemId = inventory_item_id || item_id;
  const rawBranch = branch_id || branch;
  if (!isUuid(itemId)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid inventory_item_id" } });
  }
  if (!isUuid(rawBranch)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
  }
  if (typeof min_quantity !== "number" || !Number.isFinite(min_quantity) || min_quantity < 0) {
    return res.status(400).json({ error: { code: "validation_error", message: "min_quantity must be a non-negative number" } });
  }
  try {
    const branchId = await resolveBranchId(restaurantId, rawBranch, req);
    const item = await pool.query(
      "SELECT id FROM inventory_items WHERE id = $1 AND restaurant_id = $2 AND is_active = TRUE",
      [itemId.trim(), restaurantId]
    );
    if (item.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "inventory item not found" } });
    }
    const result = await pool.query(
      `INSERT INTO inventory_stock (restaurant_id, inventory_item_id, branch_id, min_quantity)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (restaurant_id, inventory_item_id, branch_id) DO UPDATE
         SET min_quantity = EXCLUDED.min_quantity, updated_at = now()
       RETURNING inventory_item_id AS id, inventory_item_id, branch_id,
                 quantity AS current_stock, min_quantity AS minimum_stock,
                 (quantity <= min_quantity) AS is_low`,
      [restaurantId, itemId.trim(), branchId, min_quantity]
    );
    res.json({ stock: result.rows[0] });
  } catch (err) {
    sendError(res, req, err);
  }
}

/**
 * GET /api/inventory/alerts - Low stock alerts per branch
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
  let where = `WHERE s.restaurant_id = $1 AND i.is_active AND s.quantity <= s.min_quantity`;
  if (branchId) {
    params.push(branchId.trim());
    where += ` AND s.branch_id = $${params.length}`;
  }
  const result = await pool.query(
    `SELECT i.id, s.inventory_item_id, i.name, i.unit,
            s.quantity AS current_stock, s.min_quantity AS minimum_stock,
            s.branch_id, b.name AS branch_name
       FROM inventory_stock s
       JOIN inventory_items i ON i.id = s.inventory_item_id AND i.restaurant_id = s.restaurant_id
       JOIN branches b ON b.id = s.branch_id
      ${where}
      ORDER BY i.name, b.name`,
    params
  );
  res.json({ alerts: result.rows });
}

/**
 * GET /api/inventory/transactions - Auditable stock movement log
 */
async function listInventoryTransactions(req, res) {
  const restaurantId = req.restaurant_id;
  const { item_id, type, order_id, branch_id, branch } = req.query;
  const rawItemId = item_id || (req.params && req.params.item_id);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  const from = req.query.from;
  const to = req.query.to;

  const params = [restaurantId];
  let where = "WHERE t.restaurant_id = $1";
  if (rawItemId) {
    if (!isUuid(rawItemId)) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid item_id" } });
    }
    params.push(rawItemId.trim());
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
  const rawBranch = branch_id || branch;
  if (rawBranch) {
    if (!isUuid(rawBranch)) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
    }
    if (!(await branchBelongsToRestaurant(restaurantId, rawBranch.trim()))) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
    }
    params.push(rawBranch.trim());
    where += ` AND t.branch_id = $${params.length}`;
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
            COALESCE(SUM(w.waste_qty * COALESCE(t.unit_cost, 0)), 0) AS waste_cost
       FROM inventory_transactions t
       LEFT JOIN inventory_waste_movements w ON w.id = t.id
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
            t.refund_id, t.staff_id, t.note, t.created_at,
            t.branch_id, b.name AS branch_name, t.transfer_id, t.count_id
       FROM inventory_transactions t
       JOIN inventory_items i ON i.id = t.inventory_item_id
       LEFT JOIN branches b ON b.id = t.branch_id
      ${where}
      ORDER BY t.created_at DESC, t.id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );

  res.json({ transactions: result.rows, total, limit, offset, waste_cost: wasteCost });
}

/**
 * POST /api/inventory/transactions - Record a manual stock movement.
 * The branch is required (defaults to the staff branch, then default branch).
 * The type decides the sign; adjustment/transfer/count keep the sent sign.
 */
async function recordInventoryTransaction(req, res) {
  const restaurantId = req.restaurant_id;
  const {
    branch_id,
    branch,
    type,
    qty_change,
    unit_cost,
    note,
    order_id,
    refund_id,
    idempotency_key,
  } = req.body || {};
  const inventoryItemId = (req.body || {}).inventory_item_id;
  const rawQty = Number(qty_change);

  const key = idempotency_key && String(idempotency_key).trim()
    ? String(idempotency_key).trim()
    : crypto.randomUUID();

  if (!isUuid(inventoryItemId)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid inventory_item_id" } });
  }
  if (!TX_TYPES.has(type)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid type" } });
  }
  if (!Number.isFinite(rawQty) || rawQty === 0) {
    return res.status(400).json({ error: { code: "validation_error", message: "qty_change must be a non-zero number" } });
  }
  if (branch_id != null && branch_id !== "" && !isUuid(branch_id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
  }
  if (branch != null && branch !== "" && !isUuid(branch)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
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
      `SELECT id, inventory_item_id, type, qty_change, qty_after, unit_cost, order_id,
              refund_id, staff_id, note, created_at, idempotency_key, branch_id,
              transfer_id, count_id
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
      `SELECT id, min_quantity, name, unit, reorder_point, reorder_qty, supplier, unit_cost
         FROM inventory_items
        WHERE id = $1 AND restaurant_id = $2 AND is_active = TRUE`,
      [inventoryItemId.trim(), restaurantId]
    );
    if (itemResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "inventory item not found" } });
    }
    const item = itemResult.rows[0];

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

    const branchId = await resolveBranchId(restaurantId, branch_id || branch, req, client);

    if (type === "opening") {
      const dup = await client.query(
        `SELECT 1 FROM inventory_transactions
          WHERE restaurant_id = $1 AND inventory_item_id = $2 AND branch_id = $3
            AND type = 'opening' LIMIT 1`,
        [restaurantId, inventoryItemId.trim(), branchId]
      );
      if (dup.rows.length > 0) {
        await client.query("ROLLBACK");
        return res.status(409).json({
          error: {
            code: "conflict",
            message: "opening balance already exists for this item and branch; use adjustment",
          },
        });
      }
    }

    const moved = await recordMovement(client, {
      restaurantId,
      itemId: inventoryItemId.trim(),
      branchId,
      type,
      rawQty,
      unitCost: unit_cost != null ? unit_cost : null,
      staffId: req.user ? req.user.sub : null,
      note: note ? String(note).trim() : null,
      orderId: order_id ? order_id.trim() : null,
      refundId: refund_id ? refund_id.trim() : null,
      idempotencyKey: key,
    });

    await client.query("COMMIT");

    // Tell the owner when this movement pushed the branch to its minimum.
    if (moved.quantity <= moved.minQuantity) {
      notifyLowStock(restaurantId, [
        {
          id: item.id,
          name: item.name,
          unit: item.unit,
          current_stock: moved.quantity,
          minimum_stock: moved.minQuantity,
          branch_id: branchId,
        },
      ]).catch(() => {});
    }
    // Reorder automation: create a draft PO when stock hits reorder_point.
    if (Number(item.reorder_point) > 0 && moved.quantity <= Number(item.reorder_point)) {
      createReorderDrafts(restaurantId).catch(() => {});
    }

    res.status(201).json({ transaction: moved.tx });
  } catch (err) {
    await client.query("ROLLBACK");
    sendError(res, req, err);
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
            i.unit, i.unit_cost, i.purchase_unit, i.pack_size, i.conversion_factor, i.yield_pct,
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
      "SELECT id, status FROM inventory_items WHERE id = $1 AND restaurant_id = $2",
      [inventory_item_id.trim(), restaurantId]
    );
    if (itemCheck.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "inventory item not found" } });
    }
    if (itemCheck.rows[0].status !== "active") {
      return res.status(409).json({ error: { code: "conflict", message: "paused or archived materials cannot be added to recipes" } });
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
  let join = "";
  let stockSelect = "i.quantity AS current_stock, i.branch_id";
  let where = "WHERE i.restaurant_id = $1 AND i.is_active = TRUE AND i.expiry_date IS NOT NULL AND i.expiry_date <= (CURRENT_DATE + ($2 || ' days')::interval)";
  if (branchId) {
    params.push(branchId.trim());
    join = `JOIN inventory_stock s ON s.inventory_item_id = i.id AND s.branch_id = $${params.length}`;
    stockSelect = `s.quantity AS current_stock, s.branch_id`;
    where += ` AND s.quantity > 0`;
  }
  const result = await pool.query(
    `SELECT i.id, i.name, i.unit, ${stockSelect},
            i.expiry_date, i.batch_no,
            (i.expiry_date < CURRENT_DATE) AS is_expired,
            (i.expiry_date - CURRENT_DATE) AS days_until_expiry
       FROM inventory_items i
       ${join}
      ${where}
      ORDER BY i.expiry_date ASC, i.name`,
    params
  );
  res.json({ items: result.rows, days });
}

/**
 * GET /api/inventory/reorder - items at or below reorder point (per branch)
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
  let where = "WHERE i.restaurant_id = $1 AND i.is_active = TRUE AND s.quantity <= GREATEST(s.min_quantity, i.reorder_point)";
  if (branchId) {
    params.push(branchId.trim());
    where += ` AND s.branch_id = $${params.length}`;
  }
  const result = await pool.query(
    `SELECT i.id, i.name, i.unit, s.quantity AS current_stock,
            s.branch_id, s.min_quantity AS minimum_stock,
            i.reorder_point, i.reorder_qty, i.supplier, b.name AS branch_name
       FROM inventory_items i
       JOIN inventory_stock s ON s.inventory_item_id = i.id AND s.restaurant_id = i.restaurant_id
       JOIN branches b ON b.id = s.branch_id
      ${where}
      ORDER BY i.name, b.name`,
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
    `SELECT po.id, po.supplier, po.supplier_id, COALESCE(s.name, po.supplier) AS supplier_name,
            po.status, po.notes, po.branch_id, po.created_at, po.received_at,
            (SELECT COUNT(*)::int FROM purchase_order_items poi WHERE poi.purchase_order_id = po.id) AS item_count,
            (SELECT COALESCE(SUM(poi.quantity * COALESCE(poi.unit_cost,0)),0) FROM purchase_order_items poi WHERE poi.purchase_order_id = po.id) AS total_cost
       FROM purchase_orders po
       LEFT JOIN suppliers s ON s.id = po.supplier_id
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
  const { supplier, supplier_id: supplierIdAsked, notes, status, items, branch_id, branch } =
    req.body || {};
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
    const branchId = await resolveBranchId(restaurantId, branch_id || branch, req, client);
    // A supplier id wins over free text, so the price history has one row to
    // hang on. A name alone still becomes a row.
    let supplierId = null;
    let supplierName = supplier ? String(supplier).trim() : null;
    if (supplierIdAsked) {
      if (!isUuid(supplierIdAsked)) {
        await client.query("ROLLBACK");
        return res
          .status(400)
          .json({ error: { code: "validation_error", message: "invalid supplier_id" } });
      }
      const owned = await client.query(
        "SELECT id, name FROM suppliers WHERE id = $1 AND restaurant_id = $2",
        [supplierIdAsked.trim(), restaurantId]
      );
      if (owned.rows.length === 0) {
        await client.query("ROLLBACK");
        return res
          .status(400)
          .json({ error: { code: "validation_error", message: "invalid supplier" } });
      }
      supplierId = owned.rows[0].id;
      supplierName = owned.rows[0].name;
    } else {
      supplierId = supplierName ? await supplierIdForName(client, restaurantId, supplierName) : null;
    }
    const po = await client.query(
      `INSERT INTO purchase_orders (restaurant_id, supplier, supplier_id, status, notes, created_by, branch_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, status, created_at, branch_id`,
      [restaurantId, supplierName, supplierId, poStatus, notes ? String(notes).trim() : null, req.user ? req.user.sub : null, branchId]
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
    res.status(201).json({ purchase_order: { id: poId, status: po.rows[0].status, created_at: po.rows[0].created_at, branch_id: po.rows[0].branch_id } });
  } catch (err) {
    await client.query("ROLLBACK");
    sendError(res, req, err);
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
       FROM purchase_order_items poi
       JOIN inventory_items i ON i.id = poi.inventory_item_id AND i.restaurant_id = $2
      WHERE poi.purchase_order_id = $1`,
    [id.trim(), restaurantId]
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
      "SELECT id, status, branch_id, supplier_id FROM purchase_orders WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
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
    const branchId = await resolveBranchId(restaurantId, po.rows[0].branch_id, req, client);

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

      // add stock to the PO branch and write a purchase movement
      await recordMovement(client, {
        restaurantId,
        itemId: row.inventory_item_id,
        branchId,
        type: "purchase",
        rawQty: qty,
        unitCost: it.unit_cost != null ? it.unit_cost : row.unit_cost,
        staffId: req.user ? req.user.sub : null,
        note: `PO receive ${id}`,
        lotExpiry: it.expiry_date || row.expiry_date || null,
        lotBatch: it.batch_no ? String(it.batch_no).trim() : (row.batch_no ? String(row.batch_no).trim() : null),
        lotPoItemId: row.id,
      });

      // The price this supplier charged, for the item's price history. It is
      // the same number that goes into the lot and the weighted average.
      if (po.rows[0].supplier_id) {
        await recordSupplierPrice(client, {
          restaurantId,
          supplierId: po.rows[0].supplier_id,
          itemId: row.inventory_item_id,
          unitCost: it.unit_cost != null ? it.unit_cost : row.unit_cost,
          poId: id.trim(),
        });
        await client.query(
          "UPDATE inventory_items SET supplier_id = COALESCE(supplier_id, $1) WHERE id = $2 AND restaurant_id = $3",
          [po.rows[0].supplier_id, row.inventory_item_id, restaurantId]
        );
      }

      // weighted-average unit cost on receive
      const oldStockRes = await client.query(
        "SELECT COALESCE(SUM(quantity),0) AS q FROM inventory_stock WHERE inventory_item_id = $1 AND restaurant_id = $2",
        [row.inventory_item_id, restaurantId]
      );
      const oldQty = Number(oldStockRes.rows[0].q);
      const oldCostRes = await client.query(
        "SELECT unit_cost FROM inventory_items WHERE id = $1 AND restaurant_id = $2",
        [row.inventory_item_id, restaurantId]
      );
      const oldCost = Number(oldCostRes.rows[0].unit_cost || 0);
      const newCost = it.unit_cost != null ? Number(it.unit_cost) : Number(row.unit_cost || 0);
      const totalQty = oldQty + Number(qty);
      const avgCost = totalQty > 0 ? ((oldQty * oldCost) + (Number(qty) * newCost)) / totalQty : newCost;

      // item metadata only; quantity comes from inventory_stock
      await client.query(
        "UPDATE inventory_items SET expiry_date = COALESCE($1, expiry_date), batch_no = COALESCE($2, batch_no), unit_cost = $3 WHERE id = $4 AND restaurant_id = $5",
        [it.expiry_date || row.expiry_date || null, it.batch_no ? String(it.batch_no).trim() : row.batch_no, avgCost, row.inventory_item_id, restaurantId]
      );
    }

    // mark PO received if all items fully received
    const remaining = await client.query(
      "SELECT COUNT(*)::int AS c FROM purchase_order_items WHERE purchase_order_id = $1 AND received_quantity < quantity",
      [id.trim()]
    );
    if (remaining.rows[0].c === 0) {
      await client.query(
        "UPDATE purchase_orders SET status = 'received', received_at = now(), updated_at = now() WHERE id = $1 AND restaurant_id = $2",
        [id.trim(), restaurantId]
      );
    } else {
      await client.query(
        "UPDATE purchase_orders SET status = 'ordered', updated_at = now() WHERE id = $1 AND restaurant_id = $2 AND status = 'draft'",
        [id.trim(), restaurantId]
      );
    }

    await client.query("COMMIT");
    res.json({ message: "stock received", purchase_order_id: id.trim() });
    // A new purchase price can move the portion cost under the margin target.
    require("./margin")
      .checkMargins(restaurantId)
      .catch(() => {});
  } catch (err) {
    await client.query("ROLLBACK");
    sendError(res, req, err);
  } finally {
    client.release();
  }
}

/* Create a shared inventory item. Initial stock (optional) is an opening movement. */
async function createInventoryItem(req, res) {
  const restaurantId = req.restaurant_id;
  const { name, sku, unit, quantity, min_quantity, unit_cost, yield_pct, purchase_unit, pack_size, conversion_factor, supplier, branch_id, branch, expiry_date, batch_no, reorder_point, reorder_qty, material_type, category_id, status, estimated_monthly_usage } = req.body || {};
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: { code: "validation_error", message: "name is required" } });
  }
  if (branch_id != null && branch_id !== "" && !isUuid(branch_id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
  }
  if (branch != null && branch !== "" && !isUuid(branch)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
  }
  const allowedUnits = new Set(["kg", "g", "l", "ml", "pcs", "can", "carton"]);
  const normalizedUnit =
    unit == null || unit === "" ? null : String(unit).trim();
  if (normalizedUnit != null && !allowedUnits.has(normalizedUnit)) {
    return res.status(400).json({ error: { code: "validation_error", message: "unit must be one of: kg, g, l, ml, pcs, can, carton" } });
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
  const allowedPurchaseUnits = new Set(["kg", "g", "l", "ml", "pcs", "can", "carton"]);
  const normalizedPurchaseUnit =
    purchase_unit == null || purchase_unit === "" ? null : String(purchase_unit).trim();
  if (normalizedPurchaseUnit != null && !allowedPurchaseUnits.has(normalizedPurchaseUnit)) {
    return res.status(400).json({ error: { code: "validation_error", message: "purchase_unit must be one of: kg, g, l, ml, pcs, can, carton" } });
  }
  if (pack_size != null && (typeof pack_size !== "number" || pack_size <= 0 || !Number.isFinite(pack_size))) {
    return res.status(400).json({ error: { code: "validation_error", message: "pack_size must be a positive number" } });
  }
  const effectivePurchaseUnit = normalizedPurchaseUnit || normalizedUnit || "pcs";
  if ((effectivePurchaseUnit === "can" || effectivePurchaseUnit === "carton") && !(typeof pack_size === "number" && pack_size > 0)) {
    return res.status(400).json({ error: { code: "validation_error", message: "pack_size is required when purchase_unit is can or carton" } });
  }
  if (conversion_factor != null && (typeof conversion_factor !== "number" || conversion_factor <= 0 || !Number.isFinite(conversion_factor))) {
    return res.status(400).json({ error: { code: "validation_error", message: "conversion_factor must be a positive number" } });
  }
  const allowedMaterialTypes = new Set(["food", "packaging"]);
  if (material_type != null && material_type !== "" && !allowedMaterialTypes.has(String(material_type).trim())) {
    return res.status(400).json({ error: { code: "validation_error", message: "material_type must be one of: food, packaging" } });
  }
  const allowedStatuses = new Set(["active", "archived", "suspended"]);
  if (status != null && status !== "" && !allowedStatuses.has(String(status).trim())) {
    return res.status(400).json({ error: { code: "validation_error", message: "status must be one of: active, archived, suspended" } });
  }
  if (category_id != null && category_id !== "" && !isUuid(category_id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid category_id" } });
  }
  if (estimated_monthly_usage != null && (typeof estimated_monthly_usage !== "number" || estimated_monthly_usage < 0 || !Number.isFinite(estimated_monthly_usage))) {
    return res.status(400).json({ error: { code: "validation_error", message: "estimated_monthly_usage must be a non-negative number" } });
  }
  if (typeof reorder_point === "number" && (reorder_point < 0 || !Number.isFinite(reorder_point))) {
    return res.status(400).json({ error: { code: "validation_error", message: "reorder_point must be a non-negative number" } });
  }
  if (typeof reorder_qty === "number" && (reorder_qty < 0 || !Number.isFinite(reorder_qty))) {
    return res.status(400).json({ error: { code: "validation_error", message: "reorder_qty must be a non-negative number" } });
  }

  const initialQty = typeof quantity === "number" ? quantity : 0;
  const minQty = typeof min_quantity === "number" ? min_quantity : 0;

  // Reject duplicate name within the restaurant.
  const dupName = await pool.query(
    `SELECT 1 FROM inventory_items WHERE restaurant_id = $1 AND LOWER(name) = LOWER($2) LIMIT 1`,
    [restaurantId, String(name).trim()]
  );
  if (dupName.rows.length) {
    return res.status(409).json({ error: { code: "conflict", message: "an item with this name already exists" } });
  }

  if (sku && String(sku).trim()) {
    const dupSku = await pool.query(
      `SELECT 1 FROM inventory_items WHERE restaurant_id = $1 AND LOWER(sku) = LOWER($2) LIMIT 1`,
      [restaurantId, String(sku).trim()]
    );
    if (dupSku.rows.length) {
      return res.status(409).json({ error: { code: "conflict", message: "an item with this sku already exists" } });
    }
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const branchId = await resolveBranchId(restaurantId, branch_id || branch, req, client);

    const result = await client.query(
      `INSERT INTO inventory_items
         (restaurant_id, name, sku, unit, quantity, min_quantity, unit_cost, yield_pct,
          purchase_unit, pack_size, conversion_factor, supplier, branch_id, expiry_date, batch_no,
          reorder_point, reorder_qty, material_type, category_id, status, estimated_monthly_usage)
       VALUES ($1,$2,$3,$4,0,0,$5,$6,$7,$8,$9,$10,NULL,$11,$12,$13,$14,$15,$16,$17,$18)
       RETURNING id, name, sku, unit, unit_cost, branch_id, created_at, expiry_date, batch_no,
                 material_type, category_id, status, estimated_monthly_usage, purchase_unit, pack_size`,
      [
        restaurantId,
        String(name).trim(),
        sku ? String(sku).trim() : null,
        normalizedUnit || "pcs",
        unit_cost != null ? unit_cost : null,
        typeof yield_pct === "number" ? yield_pct : 100,
        effectivePurchaseUnit,
        typeof pack_size === "number" ? pack_size : null,
        typeof conversion_factor === "number" ? conversion_factor : 1,
        supplier ? String(supplier).trim() : null,
        expiry_date || null,
        batch_no ? String(batch_no).trim() : null,
        typeof reorder_point === "number" ? reorder_point : 0,
        typeof reorder_qty === "number" ? reorder_qty : 0,
        material_type ? String(material_type).trim() : "food",
        category_id ? String(category_id).trim() : null,
        status ? String(status).trim() : "active",
        typeof estimated_monthly_usage === "number" ? estimated_monthly_usage : null,
      ]
    );
    const item = result.rows[0];
    // The old free-text supplier becomes a real row, so the price history has
    // one supplier to hang on.
    if (supplier) {
      const supplierId = await supplierIdForName(client, restaurantId, supplier);
      if (supplierId) {
        await client.query("UPDATE inventory_items SET supplier_id = $1 WHERE id = $2 AND restaurant_id = $3", [
          supplierId,
          item.id,
          restaurantId,
        ]);
      }
    }

    // Make sure the target branch has a stock row with the requested minimum.
    await lockStock(client, restaurantId, item.id, branchId);
    await client.query(
      `UPDATE inventory_stock SET min_quantity = $1, updated_at = now()
        WHERE restaurant_id = $2 AND inventory_item_id = $3 AND branch_id = $4`,
      [minQty, restaurantId, item.id, branchId]
    );
    await client.query(
      "UPDATE inventory_items SET min_quantity = $1 WHERE id = $2 AND restaurant_id = $3",
      [minQty, item.id, restaurantId]
    );

    let moved = null;
    if (initialQty > 0) {
      moved = await recordMovement(client, {
        restaurantId,
        itemId: item.id,
        branchId,
        type: "opening",
        rawQty: initialQty,
        unitCost: unit_cost != null ? unit_cost : null,
        staffId: req.user ? req.user.sub : null,
        note: "opening balance",
      });
    }

    await client.query("COMMIT");
    res.status(201).json({
      item: {
        ...item,
        branch_id: branchId,
        current_stock: initialQty,
        minimum_stock: minQty,
        opening_transaction_id: moved ? moved.tx.id : null,
      },
    });
  } catch (err) {
    await client.query("ROLLBACK");
    sendError(res, req, err);
  } finally {
    client.release();
  }
}

function pickBranchId(body, ...keys) {
  for (const k of keys) {
    if (body && body[k] != null && body[k] !== "") return body[k];
  }
  return null;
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

/**
 * POST /api/inventory/transfers - Transfer a shared item between two branches.
 * The same inventory item moves: one transfer movement out of the source branch
 * and one transfer movement into the destination branch, linked by transfer_id.
 */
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
    const iid = it.inventory_item_id || it.item_id || it.id || it.source_item_id || it.source_item;
    const q = it.quantity != null ? it.quantity : it.qty;
    if (!isUuid(iid)) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid inventory_item_id" } });
    }
    if (typeof q !== "number" || !Number.isFinite(q) || q <= 0) {
      return res.status(400).json({ error: { code: "validation_error", message: "quantity must be a positive number" } });
    }
  }

  const immediate = status === "completed" || status === "received";
  const fromId = fromBranchId.trim();
  const toId = toBranchId.trim();

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const tr = await client.query(
      `INSERT INTO inventory_transfers (restaurant_id, from_branch_id, to_branch_id, status, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, status, created_at`,
      [restaurantId, fromId, toId, status, notes ? String(notes).trim() : null, req.user ? req.user.sub : null]
    );
    const transferId = tr.rows[0].id;
    const createdItems = [];

    for (const it of items) {
      const itemId = String(it.inventory_item_id || it.item_id || it.id || it.source_item_id || it.source_item).trim();
      const qty = it.quantity != null ? it.quantity : it.qty;
      const src = await client.query(
        "SELECT id, name, unit, unit_cost FROM inventory_items WHERE id = $1 AND restaurant_id = $2 AND is_active = TRUE",
        [itemId, restaurantId]
      );
      if (src.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: { code: "not_found", message: "inventory item not found" } });
      }
      const srcRow = src.rows[0];

      if (immediate) {
        const stock = await client.query(
          "SELECT quantity FROM inventory_stock WHERE restaurant_id = $1 AND inventory_item_id = $2 AND branch_id = $3",
          [restaurantId, itemId, fromId]
        );
        const onHand = stock.rows.length ? Number(stock.rows[0].quantity) : 0;
        if (onHand < qty) {
          await client.query("ROLLBACK");
          return res.status(400).json({ error: { code: "validation_error", message: "insufficient stock for transfer" } });
        }
      }

      const itemInsert = await client.query(
        `INSERT INTO inventory_transfer_items (transfer_id, inventory_item_id, to_inventory_item_id, item_name, item_unit, quantity, unit_cost)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [transferId, itemId, itemId, srcRow.name, srcRow.unit, qty, it.unit_cost != null ? it.unit_cost : srcRow.unit_cost]
      );
      createdItems.push({
        id: itemInsert.rows[0].id,
        inventory_item_id: itemId,
        to_inventory_item_id: itemId,
        item_name: srcRow.name,
        quantity: qty,
        unit_cost: it.unit_cost != null ? it.unit_cost : srcRow.unit_cost,
      });

      if (immediate) {
        await transferLots(client, {
          restaurantId,
          itemId,
          fromBranch: fromId,
          toBranch: toId,
          qty,
          unitCost: it.unit_cost != null ? it.unit_cost : srcRow.unit_cost,
          staffId: req.user ? req.user.sub : null,
          transferId,
          noteOut: `Transfer ${transferId} out`,
          noteIn: `Transfer ${transferId} in`,
        });
      }
    }

    if (immediate) {
      await client.query(
        "UPDATE inventory_transfers SET status = 'completed', received_at = now(), updated_at = now() WHERE id = $1 AND restaurant_id = $2",
        [transferId, restaurantId]
      );
    }

    await client.query("COMMIT");
    const statusNow = immediate ? "completed" : status;
    res.status(201).json({
      transfer: {
        id: transferId,
        status: statusNow,
        from_branch_id: fromId,
        to_branch_id: toId,
        notes: notes ? String(notes).trim() : null,
        created_at: tr.rows[0].created_at,
      },
      items: createdItems,
      item_count: createdItems.length,
    });
  } catch (err) {
    await client.query("ROLLBACK");
    sendError(res, req, err);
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
      `SELECT iti.id, iti.inventory_item_id, iti.to_inventory_item_id, iti.quantity, iti.item_name, iti.item_unit, iti.unit_cost
         FROM inventory_transfer_items iti
         JOIN inventory_transfers it ON it.id = iti.transfer_id AND it.restaurant_id = $2
        WHERE iti.transfer_id = $1`,
      [id.trim(), restaurantId]
    );
    for (const it of items.rows) {
      const qty = Number(it.quantity);
      const itemId = it.inventory_item_id;
      const stock = await client.query(
        "SELECT quantity FROM inventory_stock WHERE restaurant_id = $1 AND inventory_item_id = $2 AND branch_id = $3",
        [restaurantId, itemId, transfer.from_branch_id]
      );
      const onHand = stock.rows.length ? Number(stock.rows[0].quantity) : 0;
      if (onHand < qty) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: { code: "validation_error", message: "insufficient stock for transfer" } });
      }
      const item = await client.query(
        "SELECT unit_cost FROM inventory_items WHERE id = $1 AND restaurant_id = $2",
        [itemId, restaurantId]
      );
      const unitCost = it.unit_cost != null ? it.unit_cost : (item.rows[0] ? item.rows[0].unit_cost : null);

      await transferLots(client, {
        restaurantId,
        itemId,
        fromBranch: transfer.from_branch_id,
        toBranch: transfer.to_branch_id,
        qty,
        unitCost,
        staffId: req.user ? req.user.sub : null,
        transferId: id.trim(),
        noteOut: `Transfer ${id} out`,
        noteIn: `Transfer ${id} in`,
      });
      await client.query(
        `UPDATE inventory_transfer_items iti SET to_inventory_item_id = $1
          WHERE iti.id = $2
            AND EXISTS (SELECT 1 FROM inventory_transfers it WHERE it.id = iti.transfer_id AND it.restaurant_id = $3)`,
        [itemId, it.id, restaurantId]
      );
    }
    await client.query(
      "UPDATE inventory_transfers SET status = 'completed', received_at = now(), updated_at = now() WHERE id = $1 AND restaurant_id = $2",
      [id.trim(), restaurantId]
    );
    await client.query("COMMIT");
    res.json({ message: "transfer received", transfer: { id: id.trim(), status: "completed" } });
  } catch (err) {
    await client.query("ROLLBACK");
    sendError(res, req, err);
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

/* -------------------------------------------------------------------------- */
/* Stock count sheets                                                          */
/* -------------------------------------------------------------------------- */

async function loadCountDetail(q, restaurantId, countId) {
  const header = await q.query(
    `SELECT c.id, c.restaurant_id, c.branch_id, b.name AS branch_name,
            c.count_date, c.status, c.notes, c.created_by, c.posted_by,
            c.posted_at, c.created_at, c.updated_at
       FROM inventory_counts c
       JOIN branches b ON b.id = c.branch_id
      WHERE c.id = $1 AND c.restaurant_id = $2`,
    [countId, restaurantId]
  );
  if (header.rows.length === 0) return null;
  const items = await q.query(
    `SELECT ci.id, ci.count_id, ci.inventory_item_id, i.name AS item_name,
            ci.unit, ci.book_quantity, ci.actual_quantity, ci.difference,
            ci.transaction_id
       FROM inventory_count_items ci
       JOIN inventory_items i ON i.id = ci.inventory_item_id AND i.restaurant_id = $2
      WHERE ci.count_id = $1
      ORDER BY i.name`,
    [countId, restaurantId]
  );
  return { count: header.rows[0], items: items.rows };
}

async function listInventoryCounts(req, res) {
  const restaurantId = req.restaurant_id;
  const branchId = req.query.branch_id || req.query.branch;
  const status = req.query.status;
  if (branchId && !isUuid(branchId)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
  }
  if (branchId && !(await branchBelongsToRestaurant(restaurantId, branchId.trim()))) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
  }
  const params = [restaurantId];
  let where = "WHERE c.restaurant_id = $1";
  if (branchId) {
    params.push(branchId.trim());
    where += ` AND c.branch_id = $${params.length}`;
  }
  if (status) {
    params.push(String(status).trim());
    where += ` AND c.status = $${params.length}`;
  }
  try {
    const result = await pool.query(
      `SELECT c.id, c.restaurant_id, c.branch_id, b.name AS branch_name,
              c.count_date, c.status, c.notes, c.created_by, c.posted_by,
              c.posted_at, c.created_at, c.updated_at,
              (SELECT COUNT(*)::int FROM inventory_count_items ci WHERE ci.count_id = c.id) AS item_count,
              (SELECT COUNT(*)::int FROM inventory_count_items ci WHERE ci.count_id = c.id AND ci.actual_quantity IS NOT NULL) AS counted_count
         FROM inventory_counts c
         JOIN branches b ON b.id = c.branch_id
        ${where}
        ORDER BY c.count_date DESC, c.created_at DESC`,
      params
    );
    res.json({ counts: result.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function createInventoryCount(req, res) {
  const restaurantId = req.restaurant_id;
  const body = req.body || {};
  const rawBranch = body.branch_id || body.branch;
  const countDate = body.count_date ? String(body.count_date).trim() : null;
  const notes = body.notes ? String(body.notes).trim() : null;
  if (countDate && !/^\d{4}-\d{2}-\d{2}$/u.test(countDate)) {
    return res.status(400).json({ error: { code: "validation_error", message: "count_date must be YYYY-MM-DD" } });
  }
  const requestedItems = Array.isArray(body.items) ? body.items : null;
  if (requestedItems) {
    for (const it of requestedItems) {
      const iid = typeof it === "string" ? it : (it && (it.inventory_item_id || it.item_id || it.id));
      if (!isUuid(iid)) {
        return res.status(400).json({ error: { code: "validation_error", message: "invalid inventory_item_id" } });
      }
    }
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const branchId = await resolveBranchId(restaurantId, rawBranch, req, client);
    const header = await client.query(
      `INSERT INTO inventory_counts (restaurant_id, branch_id, count_date, status, notes, created_by)
       VALUES ($1, $2, COALESCE($3::date, CURRENT_DATE), 'draft', $4, $5)
       RETURNING id`,
      [restaurantId, branchId, countDate, notes, req.user ? req.user.sub : null]
    );
    const countId = header.rows[0].id;

    let itemRows;
    if (requestedItems && requestedItems.length > 0) {
      const ids = requestedItems.map((it) => (typeof it === "string" ? it : (it.inventory_item_id || it.item_id || it.id)).trim());
      itemRows = await client.query(
        `SELECT i.id, i.unit, COALESCE(s.quantity, 0) AS book_quantity
           FROM inventory_items i
           LEFT JOIN inventory_stock s
             ON s.inventory_item_id = i.id AND s.branch_id = $2
          WHERE i.restaurant_id = $1 AND i.is_active = TRUE AND i.id = ANY($3::uuid[])
          ORDER BY i.name`,
        [restaurantId, branchId, ids]
      );
    } else {
      itemRows = await client.query(
        `SELECT i.id, i.unit, COALESCE(s.quantity, 0) AS book_quantity
           FROM inventory_items i
           LEFT JOIN inventory_stock s
             ON s.inventory_item_id = i.id AND s.branch_id = $2
          WHERE i.restaurant_id = $1 AND i.is_active = TRUE
          ORDER BY i.name`,
        [restaurantId, branchId]
      );
    }
    for (const row of itemRows.rows) {
      await client.query(
        `INSERT INTO inventory_count_items (count_id, inventory_item_id, unit, book_quantity)
         VALUES ($1, $2, $3, $4)`,
        [countId, row.id, row.unit, row.book_quantity]
      );
    }
    const detail = await loadCountDetail(client, restaurantId, countId);
    await client.query("COMMIT");
    res.status(201).json(detail);
  } catch (err) {
    await client.query("ROLLBACK");
    sendError(res, req, err);
  } finally {
    client.release();
  }
}

async function getInventoryCount(req, res) {
  const restaurantId = req.restaurant_id;
  const { id } = req.params;
  if (!isUuid(id)) return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  try {
    const detail = await loadCountDetail(pool, restaurantId, id.trim());
    if (!detail) return res.status(404).json({ error: { code: "not_found", message: "count sheet not found" } });
    res.json(detail);
  } catch (err) {
    handleError(res, err, req);
  }
}

async function updateInventoryCount(req, res) {
  const restaurantId = req.restaurant_id;
  const { id } = req.params;
  if (!isUuid(id)) return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  const body = req.body || {};
  const lines = Array.isArray(body.items) ? body.items : [];
  for (const line of lines) {
    const actual = line.actual_quantity;
    if (actual != null && (typeof actual !== "number" || !Number.isFinite(actual) || actual < 0)) {
      return res.status(400).json({ error: { code: "validation_error", message: "actual_quantity must be a non-negative number or null" } });
    }
  }
  if (body.count_date != null && !/^\d{4}-\d{2}-\d{2}$/u.test(String(body.count_date))) {
    return res.status(400).json({ error: { code: "validation_error", message: "count_date must be YYYY-MM-DD" } });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const header = await client.query(
      "SELECT id, status FROM inventory_counts WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
      [id.trim(), restaurantId]
    );
    if (header.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "count sheet not found" } });
    }
    if (header.rows[0].status !== "draft") {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: { code: "conflict", message: "only a draft count sheet can be edited" } });
    }
    if (body.notes !== undefined || body.count_date !== undefined) {
      await client.query(
        `UPDATE inventory_counts
            SET notes = COALESCE($1, notes),
                count_date = COALESCE($2::date, count_date),
                updated_at = now()
          WHERE id = $3 AND restaurant_id = $4`,
        [
          body.notes !== undefined ? (body.notes ? String(body.notes).trim() : null) : null,
          body.count_date != null ? String(body.count_date) : null,
          id.trim(),
          restaurantId,
        ]
      );
    }
    for (const line of lines) {
      const actual = line.actual_quantity == null ? null : Number(line.actual_quantity);
      if (line.id && isUuid(line.id)) {
        const upd = await client.query(
          `UPDATE inventory_count_items SET actual_quantity = $1
            WHERE id = $2 AND count_id = $3 RETURNING id`,
          [actual, line.id.trim(), id.trim()]
        );
        if (upd.rows.length === 0) {
          await client.query("ROLLBACK");
          return res.status(404).json({ error: { code: "not_found", message: "count line not found" } });
        }
      } else if (line.inventory_item_id && isUuid(line.inventory_item_id)) {
        const upd = await client.query(
          `UPDATE inventory_count_items SET actual_quantity = $1
            WHERE count_id = $2 AND inventory_item_id = $3 RETURNING id`,
          [actual, id.trim(), line.inventory_item_id.trim()]
        );
        if (upd.rows.length === 0) {
          await client.query("ROLLBACK");
          return res.status(404).json({ error: { code: "not_found", message: "count line not found" } });
        }
      }
    }
    const detail = await loadCountDetail(client, restaurantId, id.trim());
    await client.query("COMMIT");
    res.json(detail);
  } catch (err) {
    await client.query("ROLLBACK");
    sendError(res, req, err);
  } finally {
    client.release();
  }
}

/**
 * POST /api/inventory/counts/:id/post - Post the sheet and apply every
 * difference to the branch stock immediately as a 'count' movement.
 */
async function postInventoryCount(req, res) {
  const restaurantId = req.restaurant_id;
  const { id } = req.params;
  if (!isUuid(id)) return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const header = await client.query(
      "SELECT id, branch_id, count_date, status FROM inventory_counts WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
      [id.trim(), restaurantId]
    );
    if (header.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "count sheet not found" } });
    }
    const count = header.rows[0];
    if (count.status === "posted") {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: { code: "conflict", message: "count sheet is already posted" } });
    }
    if (count.status !== "draft") {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: { code: "conflict", message: "count sheet is cancelled" } });
    }

    const lines = await client.query(
      `SELECT ci.id, ci.inventory_item_id, ci.book_quantity, ci.actual_quantity
         FROM inventory_count_items ci
        WHERE ci.count_id = $1
        ORDER BY ci.created_at, ci.id`,
      [id.trim()]
    );
    for (const line of lines.rows) {
      if (line.actual_quantity == null) continue;
      const diff = Number((Number(line.actual_quantity) - Number(line.book_quantity)).toFixed(3));
      if (diff === 0) continue;
      const moved = await recordMovement(client, {
        restaurantId,
        itemId: line.inventory_item_id,
        branchId: count.branch_id,
        type: "count",
        rawQty: diff,
        staffId: req.user ? req.user.sub : null,
        note: `Stock count ${String(count.count_date).slice(0, 10)}`,
        countId: count.id,
      });
      await client.query(
        `UPDATE inventory_count_items SET transaction_id = $1
          WHERE id = $2 AND count_id = $3
            AND EXISTS (SELECT 1 FROM inventory_counts c WHERE c.id = inventory_count_items.count_id AND c.restaurant_id = $4)`,
        [moved.tx.id, line.id, id.trim(), restaurantId]
      );
    }
    await client.query(
      `UPDATE inventory_counts
          SET status = 'posted', posted_by = $1, posted_at = now(), updated_at = now()
        WHERE id = $2 AND restaurant_id = $3`,
      [req.user ? req.user.sub : null, id.trim(), restaurantId]
    );
    const detail = await loadCountDetail(client, restaurantId, id.trim());
    await client.query("COMMIT");
    res.json(detail);
  } catch (err) {
    await client.query("ROLLBACK");
    sendError(res, req, err);
  } finally {
    client.release();
  }
}

async function cancelInventoryCount(req, res) {
  const restaurantId = req.restaurant_id;
  const { id } = req.params;
  if (!isUuid(id)) return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  try {
    const header = await pool.query(
      "SELECT id, status FROM inventory_counts WHERE id = $1 AND restaurant_id = $2",
      [id.trim(), restaurantId]
    );
    if (header.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "count sheet not found" } });
    }
    if (header.rows[0].status !== "draft") {
      return res.status(409).json({ error: { code: "conflict", message: "only a draft count sheet can be cancelled" } });
    }
    const upd = await pool.query(
      `UPDATE inventory_counts SET status = 'cancelled', updated_at = now()
        WHERE id = $1 AND restaurant_id = $2 RETURNING id, status`,
      [id.trim(), restaurantId]
    );
    res.json({ count: upd.rows[0] });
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
  const { unit_cost, yield_pct, purchase_unit, pack_size, conversion_factor, name, sku, unit, min_quantity, supplier, reorder_point, reorder_qty, material_type, category_id, status, estimated_monthly_usage } = req.body || {};
  if (unit_cost != null && (typeof unit_cost !== "number" || unit_cost < 0 || !Number.isFinite(unit_cost))) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid unit_cost" } });
  }
  if (yield_pct != null && (typeof yield_pct !== "number" || yield_pct <= 0 || yield_pct > 100 || !Number.isFinite(yield_pct))) {
    return res.status(400).json({ error: { code: "validation_error", message: "yield_pct must be between 1 and 100" } });
  }
  const allowedUnits = new Set(["kg", "g", "l", "ml", "pcs", "can", "carton"]);
  const normalizedPurchaseUnit =
    purchase_unit == null || purchase_unit === "" ? null : String(purchase_unit).trim();
  if (normalizedPurchaseUnit != null && !allowedUnits.has(normalizedPurchaseUnit)) {
    return res.status(400).json({ error: { code: "validation_error", message: "purchase_unit must be one of: kg, g, l, ml, pcs, can, carton" } });
  }
  if (pack_size != null && (typeof pack_size !== "number" || pack_size <= 0 || !Number.isFinite(pack_size))) {
    return res.status(400).json({ error: { code: "validation_error", message: "pack_size must be a positive number" } });
  }
  if (conversion_factor != null && (typeof conversion_factor !== "number" || conversion_factor <= 0 || !Number.isFinite(conversion_factor))) {
    return res.status(400).json({ error: { code: "validation_error", message: "conversion_factor must be a positive number" } });
  }
  const allowedMaterialTypes = new Set(["food", "packaging"]);
  if (material_type != null && material_type !== "" && !allowedMaterialTypes.has(String(material_type).trim())) {
    return res.status(400).json({ error: { code: "validation_error", message: "material_type must be one of: food, packaging" } });
  }
  const allowedStatuses = new Set(["active", "archived", "suspended"]);
  if (status != null && status !== "" && !allowedStatuses.has(String(status).trim())) {
    return res.status(400).json({ error: { code: "validation_error", message: "status must be one of: active, archived, suspended" } });
  }
  if (category_id != null && category_id !== "" && !isUuid(category_id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid category_id" } });
  }
  if (estimated_monthly_usage != null && (typeof estimated_monthly_usage !== "number" || estimated_monthly_usage < 0 || !Number.isFinite(estimated_monthly_usage))) {
    return res.status(400).json({ error: { code: "validation_error", message: "estimated_monthly_usage must be a non-negative number" } });
  }
  try {
    const existing = await pool.query(
      "SELECT id, quantity, status, unit, purchase_unit, pack_size, conversion_factor FROM inventory_items WHERE id = $1 AND restaurant_id = $2",
      [id, restaurantId]
    );
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "inventory item not found" } });
    }
    const nextStatus = status !== undefined ? String(status).trim() : "";
    if (nextStatus === "archived" || nextStatus === "suspended") {
      const action = nextStatus === "archived" ? "archive" : "suspend";
      const stockRes = await pool.query(
        "SELECT quantity FROM inventory_items WHERE id = $1 AND restaurant_id = $2",
        [id, restaurantId]
      );
      if (Number(stockRes.rows[0]?.quantity || 0) > 0) {
        return res.status(409).json({ error: { code: "conflict", message: `cannot ${action} an item with stock on hand` } });
      }
      const usageCount = await countItemUsage(pool, restaurantId, id);
      if (usageCount > 0) {
        return res.status(409).json({ error: { code: "conflict", message: `cannot ${action} an item used in a recipe` } });
      }
    }
    if (name !== undefined && name !== null && String(name).trim() !== "") {
      const dup = await pool.query(
        `SELECT 1 FROM inventory_items WHERE restaurant_id = $1 AND LOWER(name) = LOWER($2) AND id <> $3 LIMIT 1`,
        [restaurantId, String(name).trim(), id]
      );
      if (dup.rows.length) {
        return res.status(409).json({ error: { code: "conflict", message: "an item with this name already exists" } });
      }
    }
    if (sku !== undefined && sku != null && String(sku).trim() !== "") {
      const dupSku = await pool.query(
        `SELECT 1 FROM inventory_items WHERE restaurant_id = $1 AND LOWER(sku) = LOWER($2) AND id <> $3 LIMIT 1`,
        [restaurantId, String(sku).trim(), id]
      );
      if (dupSku.rows.length) {
        return res.status(409).json({ error: { code: "conflict", message: "an item with this sku already exists" } });
      }
    }
    const effectivePurchaseUnit = normalizedPurchaseUnit || existing.rows[0].purchase_unit || unit || existing.rows[0].unit || "pcs";
    const nextPackSize = pack_size !== undefined ? pack_size : existing.rows[0].pack_size;
    if ((effectivePurchaseUnit === "can" || effectivePurchaseUnit === "carton") && !(Number(nextPackSize) > 0)) {
      return res.status(400).json({ error: { code: "validation_error", message: "pack_size is required when purchase_unit is can or carton" } });
    }
    const stock = Number(existing.rows[0].quantity);
    if (stock > 0) {
      const current = existing.rows[0];
      const currentUnit = current.unit || "pcs";
      const nextUnit = unit !== undefined
        ? (unit != null && String(unit).trim() !== "" ? String(unit).trim() : "pcs")
        : currentUnit;
      const nextPurchaseUnit = purchase_unit !== undefined ? normalizedPurchaseUnit : current.purchase_unit;
      const nextConversionFactor = conversion_factor !== undefined
        ? (conversion_factor != null ? conversion_factor : 1)
        : Number(current.conversion_factor);
      const changed = [];
      if (nextUnit !== currentUnit) changed.push("unit");
      if ((nextPurchaseUnit || null) !== (current.purchase_unit || null)) changed.push("purchase_unit");
      if (Number(nextConversionFactor) !== Number(current.conversion_factor)) changed.push("conversion_factor");
      if (changed.length > 0) {
        return res.status(409).json({
          error: {
            code: "conflict",
            message: `cannot change ${changed.join(", ")} while stock exists`,
          },
        });
      }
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
    if (pack_size !== undefined) {
      params.push(pack_size != null ? pack_size : null);
      sets.push(`pack_size = $${params.length}`);
    }
    if (conversion_factor !== undefined) {
      params.push(conversion_factor != null ? conversion_factor : 1);
      sets.push(`conversion_factor = $${params.length}`);
    }
    if (name !== undefined) {
      params.push(name != null ? String(name).trim() : null);
      sets.push(`name = $${params.length}`);
    }
    if (sku !== undefined) {
      params.push(sku != null && String(sku).trim() !== "" ? String(sku).trim() : null);
      sets.push(`sku = $${params.length}`);
    }
    if (unit !== undefined) {
      params.push(unit != null && String(unit).trim() !== "" ? String(unit).trim() : "pcs");
      sets.push(`unit = $${params.length}`);
    }
    if (supplier !== undefined) {
      params.push(supplier != null && String(supplier).trim() !== "" ? String(supplier).trim() : null);
      sets.push(`supplier = $${params.length}`);
    }
    if (min_quantity !== undefined) {
      params.push(typeof min_quantity === "number" ? min_quantity : 0);
      sets.push(`min_quantity = $${params.length}`);
    }
    if (reorder_point !== undefined) {
      params.push(typeof reorder_point === "number" ? reorder_point : 0);
      sets.push(`reorder_point = $${params.length}`);
    }
    if (reorder_qty !== undefined) {
      params.push(typeof reorder_qty === "number" ? reorder_qty : 0);
      sets.push(`reorder_qty = $${params.length}`);
    }
    if (material_type !== undefined) {
      params.push(material_type != null && String(material_type).trim() !== "" ? String(material_type).trim() : "food");
      sets.push(`material_type = $${params.length}`);
    }
    if (category_id !== undefined) {
      params.push(category_id != null && String(category_id).trim() !== "" ? String(category_id).trim() : null);
      sets.push(`category_id = $${params.length}`);
    }
    if (status !== undefined) {
      params.push(status != null && String(status).trim() !== "" ? String(status).trim() : "active");
      sets.push(`status = $${params.length}`);
    }
    if (estimated_monthly_usage !== undefined) {
      params.push(typeof estimated_monthly_usage === "number" ? estimated_monthly_usage : null);
      sets.push(`estimated_monthly_usage = $${params.length}`);
    }
    if (sets.length === 0) {
      return res.json({ ok: true });
    }
    params.push(id, restaurantId);
    await pool.query(
      `UPDATE inventory_items SET ${sets.join(", ")} WHERE id = $${params.length - 1} AND restaurant_id = $${params.length}`,
      params
    );
    // Keep the supplier row in step with the printed name.
    if (supplier !== undefined) {
      const supplierId = await supplierIdForName(pool, restaurantId, supplier);
      await pool.query(
        "UPDATE inventory_items SET supplier_id = $1 WHERE id = $2 AND restaurant_id = $3",
        [supplierId, id, restaurantId]
      );
    }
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
 * Internal: create draft POs for low branch stock, grouped by supplier.
 * Idempotent: skips suppliers that already have an open (draft/ordered) PO
 * created within the last 24 hours.
 */
async function createReorderDrafts(restaurantId) {
  const items = await pool.query(
    `SELECT i.id, i.reorder_point, i.reorder_qty, i.supplier, s.branch_id, i.unit_cost
       FROM inventory_items i
       JOIN inventory_stock s ON s.inventory_item_id = i.id AND s.restaurant_id = i.restaurant_id
      WHERE i.restaurant_id = $1 AND i.is_active = TRUE
        AND i.reorder_point > 0 AND s.quantity <= i.reorder_point`,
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
 * GET /api/inventory/forecast - estimated days of stock per item (total, or one branch)
 */
async function inventoryForecast(req, res) {
  const restaurantId = req.restaurant_id;
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
  const branchId = req.query.branch_id || req.query.branch;
  if (branchId && !isUuid(branchId)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
  }
  if (branchId && !(await branchBelongsToRestaurant(restaurantId, branchId.trim()))) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
  }
  try {
    const params = [restaurantId, days];
    let stockExpr = "i.quantity";
    if (branchId) {
      params.push(branchId.trim());
      stockExpr = "COALESCE((SELECT s.quantity FROM inventory_stock s WHERE s.inventory_item_id = i.id AND s.branch_id = $3), 0)";
    }
    const result = await pool.query(
      `SELECT i.id, i.name, i.unit, ${stockExpr} AS current_stock,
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
      params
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

/**
 * Internal: suggested purchase quantities per item and branch.
 * Target stock = the larger of the reorder point and cover_days of average
 * daily usage. Open (draft/ordered) purchase orders count as incoming stock,
 * so the same shortage is not ordered twice.
 */
async function computeSuggestions(restaurantId, branchId, coverDays, db = pool) {
  const params = [restaurantId];
  let branchWhere = "";
  if (branchId) {
    params.push(branchId);
    branchWhere = ` AND s.branch_id = $${params.length}`;
  }
  const result = await db.query(
    `SELECT i.id, i.name, i.unit, i.reorder_point, i.supplier, i.unit_cost,
            s.branch_id, b.name AS branch_name, s.quantity AS current_stock,
            COALESCE(u.usage_qty, 0) / 30.0 AS avg_daily_usage,
            COALESCE(po.on_order, 0) AS on_order
       FROM inventory_items i
       JOIN inventory_stock s ON s.inventory_item_id = i.id AND s.restaurant_id = i.restaurant_id
       JOIN branches b ON b.id = s.branch_id AND b.is_active = TRUE
       LEFT JOIN (
         SELECT inventory_item_id, branch_id, SUM(ABS(qty_change)) AS usage_qty
           FROM inventory_transactions
          WHERE restaurant_id = $1 AND type = 'usage'
            AND created_at >= now() - interval '30 days'
          GROUP BY inventory_item_id, branch_id
       ) u ON u.inventory_item_id = i.id AND u.branch_id = s.branch_id
       LEFT JOIN (
         SELECT poi.inventory_item_id, po.branch_id, SUM(poi.quantity) AS on_order
           FROM purchase_order_items poi
           JOIN purchase_orders po ON po.id = poi.purchase_order_id
          WHERE po.restaurant_id = $1 AND po.status IN ('draft', 'ordered')
          GROUP BY poi.inventory_item_id, po.branch_id
       ) po ON po.inventory_item_id = i.id AND po.branch_id = s.branch_id
      WHERE i.restaurant_id = $1 AND i.is_active = TRUE${branchWhere}
      ORDER BY i.name, b.name`,
    params
  );
  const items = [];
  for (const r of result.rows) {
    const stock = Number(r.current_stock);
    const reorderPoint = Number(r.reorder_point) || 0;
    const avgDaily = Number(r.avg_daily_usage) || 0;
    const onOrder = Number(r.on_order) || 0;
    const target = Math.max(reorderPoint, avgDaily * coverDays);
    // Round before ceil so a decimal artifact (0.1 * 10 = 1.0000000000000002)
    // does not add one extra unit to an exact boundary.
    const suggested = Math.max(0, Math.ceil(Number((target - stock - onOrder).toFixed(6))));
    if (suggested <= 0) continue;
    const daysRemaining = avgDaily > 0 ? Math.round((stock / avgDaily) * 10) / 10 : null;
    const priority = stock <= 0 || (daysRemaining !== null && daysRemaining <= 2) ? "high" : "normal";
    items.push({
      id: r.id,
      name: r.name,
      unit: r.unit,
      branch_id: r.branch_id,
      branch_name: r.branch_name,
      current_stock: stock,
      reorder_point: reorderPoint,
      avg_daily_usage: Math.round(avgDaily * 100) / 100,
      days_remaining: daysRemaining,
      on_order: onOrder,
      suggested_qty: suggested,
      supplier: r.supplier,
      unit_cost: Number(r.unit_cost) || 0,
      estimated_cost: Math.round(suggested * (Number(r.unit_cost) || 0) * 100) / 100,
      priority,
    });
  }
  items.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority === "high" ? -1 : 1;
    const da = a.days_remaining === null ? Infinity : a.days_remaining;
    const db = b.days_remaining === null ? Infinity : b.days_remaining;
    return da - db || a.name.localeCompare(b.name);
  });
  return items;
}

async function parseSuggestionQuery(req, res, allowBody) {
  const src = allowBody ? { ...(req.query || {}), ...(req.body || {}) } : req.query || {};
  const rawsBranch = src.branch_id || src.branch;
  const branchId = rawsBranch ? String(rawsBranch).trim() : null;
  if (branchId && !isUuid(branchId)) {
    res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
    return null;
  }
  if (branchId && !(await branchBelongsToRestaurant(req.restaurant_id, branchId))) {
    res.status(400).json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
    return null;
  }
  const rawDays = src.cover_days;
  let coverDays = 7;
  if (rawDays !== undefined && rawDays !== "") {
    const n = Number(rawDays);
    if (!Number.isInteger(n) || n < 1 || n > 90) {
      res.status(400).json({ error: { code: "validation_error", message: "cover_days must be 1 to 90" } });
      return null;
    }
    coverDays = n;
  }
  return { branchId, coverDays };
}

/**
 * GET /api/inventory/suggestions - what to buy now, and how much.
 */
async function inventorySuggestions(req, res) {
  const query = await parseSuggestionQuery(req, res, false);
  if (!query) return;
  try {
    const items = await computeSuggestions(req.restaurant_id, query.branchId, query.coverDays);
    const total = Math.round(items.reduce((sum, it) => sum + it.estimated_cost, 0) * 100) / 100;
    res.json({ cover_days: query.coverDays, items, total_estimated_cost: total });
  } catch (err) {
    handleError(res, err, req);
  }
}

/**
 * POST /api/inventory/suggestions/order - turn the suggestions into draft POs,
 * grouped by supplier and branch. Skips a group that already has an open PO
 * from the last 24 hours, so double clicks do not duplicate orders.
 */
async function createSuggestionsOrder(req, res) {
  const query = await parseSuggestionQuery(req, res, true);
  if (!query) return;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const items = await computeSuggestions(req.restaurant_id, query.branchId, query.coverDays, client);
    const groups = new Map();
    for (const it of items) {
      const key = `${it.supplier || ""}|${it.branch_id}`;
      if (!groups.has(key)) groups.set(key, { supplier: it.supplier || null, branch_id: it.branch_id, items: [] });
      groups.get(key).items.push(it);
    }
    const created = [];
    const skipped = [];
    for (const group of groups.values()) {
      const existing = await client.query(
        `SELECT id FROM purchase_orders
          WHERE restaurant_id = $1 AND supplier IS NOT DISTINCT FROM $2 AND branch_id = $3
            AND status IN ('draft','ordered') AND created_at > now() - interval '24 hours'`,
        [req.restaurant_id, group.supplier, group.branch_id]
      );
      if (existing.rows.length > 0) {
        skipped.push({ supplier: group.supplier, branch_id: group.branch_id, po_id: existing.rows[0].id });
        continue;
      }
      const po = await client.query(
        `INSERT INTO purchase_orders (restaurant_id, supplier, status, notes, created_by, branch_id)
         VALUES ($1, $2, 'draft', $3, $4, $5) RETURNING id`,
        [req.restaurant_id, group.supplier, "From stock suggestions", req.user ? req.user.sub : null, group.branch_id]
      );
      const poId = po.rows[0].id;
      for (const it of group.items) {
        await client.query(
          `INSERT INTO purchase_order_items (purchase_order_id, inventory_item_id, quantity, unit_cost)
           VALUES ($1, $2, $3, $4)`,
          [poId, it.id, it.suggested_qty, it.unit_cost]
        );
      }
      created.push({ id: poId, supplier: group.supplier, branch_id: group.branch_id, item_count: group.items.length });
    }
    await client.query("COMMIT");
    res.status(created.length ? 201 : 200).json({ created, skipped });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

/**
 * GET /api/inventory/lots - list lots (batches) with remaining stock
 */
async function listLots(req, res) {
  const restaurantId = req.restaurant_id;
  const branchFilter = req.query.branch_id || req.query.branch;
  await expireExpiredLots(pool, restaurantId, branchFilter ? branchFilter.trim() : null, null).catch(() => {});
  const { item_id, branch_id, branch } = req.query;
  const includeEmpty = req.query.include_empty === "true";
  const params = [restaurantId];
  let where = "WHERE l.restaurant_id = $1";
  if (item_id) {
    if (!isUuid(item_id)) return res.status(400).json({ error: { code: "validation_error", message: "invalid item_id" } });
    params.push(item_id.trim());
    where += ` AND l.inventory_item_id = $${params.length}`;
  }
  if (branch_id || branch) {
    const b = (branch_id || branch).trim();
    if (!isUuid(b)) return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
    params.push(b);
    where += ` AND l.branch_id = $${params.length}`;
  }
  if (!includeEmpty) where += " AND l.remaining_qty > 0";
  const result = await pool.query(
    `SELECT l.id, l.inventory_item_id, i.name AS item_name, i.unit,
            l.branch_id, b.name AS branch_name,
            l.batch_no, l.expiry_date::text AS expiry_date,
            l.received_qty, l.remaining_qty, l.unit_cost,
            (l.expiry_date IS NOT NULL AND l.expiry_date < CURRENT_DATE) AS is_expired,
            l.created_at
       FROM inventory_lots l
       JOIN inventory_items i ON i.id = l.inventory_item_id AND i.restaurant_id = l.restaurant_id
       JOIN branches b ON b.id = l.branch_id
      ${where}
      ORDER BY l.expiry_date ASC NULLS LAST, l.created_at ASC`,
    params
  );
  res.json({ lots: result.rows });
}

/**
 * POST /api/inventory/expire - waste all expired lots (remaining -> 0) for a branch.
 */
async function expireLots(req, res) {
  const restaurantId = req.restaurant_id;
  const { branch_id, branch } = req.body || {};
  const rawBranch = branch_id || branch;
  let branchId = null;
  if (rawBranch) {
    if (!isUuid(rawBranch)) return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
    if (!(await branchBelongsToRestaurant(restaurantId, rawBranch.trim()))) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
    }
    branchId = rawBranch.trim();
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await expireExpiredLots(client, restaurantId, branchId, req.user ? req.user.sub : null);
    await client.query("COMMIT");
    res.json(result);
  } catch (err) {
    await client.query("ROLLBACK");
    sendError(res, req, err);
  } finally {
    client.release();
  }
}

async function materialsKpi(req, res) {
  const restaurantId = req.restaurant_id;
  try {
    const result = await pool.query(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE status = 'active')::int AS active,
         COUNT(*) FILTER (WHERE status = 'archived')::int AS archived,
         COUNT(*) FILTER (WHERE status = 'suspended')::int AS suspended,
         COUNT(*) FILTER (WHERE min_quantity > 0 AND quantity > 0 AND quantity <= min_quantity)::int AS low_stock,
         COUNT(*) FILTER (WHERE quantity = 0)::int AS zero_stock,
         COALESCE(SUM(quantity * COALESCE(unit_cost, 0) / NULLIF(conversion_factor, 0)), 0)::numeric AS total_value
       FROM inventory_items
      WHERE restaurant_id = $1`,
      [restaurantId]
    );
    const r = result.rows[0];
    res.json({
      total: r.total,
      active: r.active,
      archived: r.archived,
      suspended: r.suspended,
      low_stock: r.low_stock,
      zero_stock: r.zero_stock,
      total_value: Number(r.total_value),
    });
  } catch (err) {
    sendError(res, req, err);
  }
}

async function listInventoryCategories(req, res) {
  const restaurantId = req.restaurant_id;
  try {
    const result = await pool.query(
      `SELECT id, name, material_type, sort_order, created_at
         FROM inventory_categories
        WHERE restaurant_id = $1
        ORDER BY material_type, sort_order, name`,
      [restaurantId]
    );
    res.json({ categories: result.rows });
  } catch (err) {
    sendError(res, req, err);
  }
}

async function createInventoryCategory(req, res) {
  const restaurantId = req.restaurant_id;
  const { name, material_type, sort_order } = req.body || {};
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: { code: "validation_error", message: "name is required" } });
  }
  const mt = material_type ? String(material_type).trim() : "food";
  if (!new Set(["food", "packaging"]).has(mt)) {
    return res.status(400).json({ error: { code: "validation_error", message: "material_type must be one of: food, packaging" } });
  }
  try {
    const result = await pool.query(
      `INSERT INTO inventory_categories (restaurant_id, name, material_type, sort_order)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, material_type, sort_order, created_at`,
      [restaurantId, String(name).trim(), mt, typeof sort_order === "number" ? sort_order : 0]
    );
    res.status(201).json({ category: result.rows[0] });
  } catch (err) {
    if (err && err.code === "23505") {
      return res.status(409).json({ error: { code: "conflict", message: "category already exists" } });
    }
    sendError(res, req, err);
  }
}

async function deleteInventoryCategory(req, res) {
  const restaurantId = req.restaurant_id;
  const id = String(req.params.id || "").trim();
  if (!isUuid(id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  }
  try {
    // Prevent deleting a category in use.
    const inUse = await pool.query(
      `SELECT COUNT(*)::int AS c FROM inventory_items WHERE restaurant_id = $1 AND category_id = $2`,
      [restaurantId, id]
    );
    if (inUse.rows[0].c > 0) {
      return res.status(409).json({ error: { code: "conflict", message: "category is in use" } });
    }
    const result = await pool.query(
      `DELETE FROM inventory_categories WHERE id = $1 AND restaurant_id = $2 RETURNING id`,
      [id, restaurantId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "category not found" } });
    }
    res.json({ ok: true });
  } catch (err) {
    sendError(res, req, err);
  }
}

async function runExpirySweep() {
  try {
    // Scheduler path: list restaurants with the system pool, then expire each
    // restaurant's lots on the normal pool inside its tenant context.
    const restaurants = await systemPool.query("SELECT id FROM restaurants");
    for (const r of restaurants.rows) {
      await runWithTenant(r.id, () =>
        expireExpiredLots(pool, r.id, null, null).catch(() => {})
      );
    }
  } catch (err) {
    // best-effort
  }
}

async function wasteReport(req, res) {
  const restaurantId = req.restaurant_id;
  const from = req.query.from ? String(req.query.from).trim() : null;
  const to = req.query.to ? String(req.query.to).trim() : null;
  const branchId = req.query.branch_id ? String(req.query.branch_id).trim() : null;
  try {
    const conditions = ["it.restaurant_id = $1"];
    const params = [restaurantId];
    if (from) {
      params.push(from);
      conditions.push(`it.created_at >= $${params.length}::date`);
    }
    if (to) {
      params.push(to);
      conditions.push(`it.created_at < ($${params.length}::date + INTERVAL '1 day')`);
    }
    if (branchId && /^[0-9a-f-]{36}$/i.test(branchId)) {
      params.push(branchId);
      conditions.push(`it.branch_id = $${params.length}`);
    }
    const result = await pool.query(
      `SELECT i.id AS item_id, i.name AS item_name, i.unit,
              DATE(it.created_at) AS day,
              SUM(it.waste_qty)::numeric AS qty,
              SUM(it.waste_qty * COALESCE(i.unit_cost,0))::numeric AS cost
         FROM inventory_waste_movements it
         JOIN inventory_items i ON i.id = it.inventory_item_id
        WHERE ${conditions.join(" AND ")}
        GROUP BY i.id, i.name, i.unit, DATE(it.created_at)
        ORDER BY day DESC, i.name`,
      params
    );
    res.json({ waste: result.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}


async function deleteInventoryItem(req, res) {
  const restaurantId = req.restaurant_id;
  const id = String(req.params.id || "").trim();
  if (!isUuid(id)) return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  try {
    const stock = await pool.query(
      "SELECT COALESCE(SUM(quantity),0) AS q FROM inventory_stock WHERE inventory_item_id = $1 AND restaurant_id = $2",
      [id, restaurantId]
    );
    if (Number(stock.rows[0].q) > 0) {
      return res.status(409).json({ error: { code: "conflict", message: "cannot delete an item with stock on hand" } });
    }
    const usageCount = await countItemUsage(pool, restaurantId, id);
    if (usageCount > 0) {
      return res.status(409).json({ error: { code: "conflict", message: "cannot delete an item used in a recipe" } });
    }
    const tx = await pool.query(
      "SELECT COUNT(*)::int AS c FROM inventory_transactions WHERE inventory_item_id = $1 AND restaurant_id = $2",
      [id, restaurantId]
    );
    if (tx.rows[0].c > 0) {
      return res.status(409).json({ error: { code: "conflict", message: "cannot delete an item with movement history" } });
    }
    const r = await pool.query("DELETE FROM inventory_items WHERE id = $1 AND restaurant_id = $2", [id, restaurantId]);
    if (r.rowCount === 0) return res.status(404).json({ error: { code: "not_found", message: "inventory item not found" } });
    res.json({ ok: true });
  } catch (err) {
    handleError(res, err, req);
  }
}


function parseCsvText(text) {
  const lines = String(text || "").split(/\r?\n/).filter((l) => l.trim() !== "");
  if (!lines.length) return [];
  const splitLine = (line) => {
    const out = [];
    let cur = "";
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"') {
          if (line[i + 1] === '"') {
            cur += '"';
            i += 1;
          } else {
            quoted = false;
          }
        } else {
          cur += ch;
        }
      } else if (ch === '"') {
        quoted = true;
      } else if (ch === ",") {
        out.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };
  const header = splitLine(lines[0]);
  const rows = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = splitLine(lines[i]);
    const obj = {};
    header.forEach((h, idx) => {
      obj[h] = cols[idx] != null ? cols[idx] : "";
    });
    rows.push(obj);
  }
  return rows;
}

const IMPORT_UNITS = new Set(["kg", "g", "l", "ml", "pcs", "can", "carton"]);
const IMPORT_TYPES = new Set(["food", "packaging"]);
const IMPORT_STATUSES = new Set(["active", "archived", "suspended"]);

function importNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value).trim());
  return Number.isFinite(n) ? n : NaN;
}

function normalizeImportRow(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const get = (...keys) => {
    for (const key of keys) {
      if (r[key] !== undefined && r[key] !== null && String(r[key]).trim() !== "") {
        return String(r[key]).trim();
      }
    }
    return "";
  };
  const errors = [];
  const name = get("name", "Name");
  if (!name) errors.push("name is required");
  const sku = get("sku", "SKU") || null;
  const materialType = (get("material_type", "type") || "food").toLowerCase();
  if (!IMPORT_TYPES.has(materialType)) errors.push("material_type must be one of: food, packaging");
  const unit = (get("unit") || "pcs").toLowerCase();
  if (!IMPORT_UNITS.has(unit)) errors.push("unit must be one of: kg, g, l, ml, pcs, can, carton");
  const purchaseUnitRaw = get("purchase_unit");
  const purchaseUnit = purchaseUnitRaw ? purchaseUnitRaw.toLowerCase() : null;
  if (purchaseUnit && !IMPORT_UNITS.has(purchaseUnit)) {
    errors.push("purchase_unit must be one of: kg, g, l, ml, pcs, can, carton");
  }
  const packSize = importNumber(r.pack_size);
  if (packSize !== null && (Number.isNaN(packSize) || packSize <= 0)) {
    errors.push("pack_size must be a positive number");
  }
  const unitCost = importNumber(r.unit_cost);
  if (unitCost !== null && (Number.isNaN(unitCost) || unitCost < 0)) {
    errors.push("unit_cost must be a non-negative number");
  }
  const conversionFactor = importNumber(r.conversion_factor);
  if (conversionFactor !== null && (Number.isNaN(conversionFactor) || conversionFactor <= 0)) {
    errors.push("conversion_factor must be a positive number");
  }
  const yieldPct = importNumber(r.yield_pct);
  if (yieldPct !== null && (Number.isNaN(yieldPct) || yieldPct < 1 || yieldPct > 100)) {
    errors.push("yield_pct must be between 1 and 100");
  }
  const status = (get("status") || "active").toLowerCase();
  if (!IMPORT_STATUSES.has(status)) errors.push("status must be one of: active, archived, suspended");
  const monthlyUsage = importNumber(r.estimated_monthly_usage);
  if (monthlyUsage !== null && (Number.isNaN(monthlyUsage) || monthlyUsage < 0)) {
    errors.push("estimated_monthly_usage must be a non-negative number");
  }
  const effectivePurchaseUnit = purchaseUnit || unit;
  if ((effectivePurchaseUnit === "can" || effectivePurchaseUnit === "carton") && !(packSize > 0)) {
    errors.push("pack_size is required when purchase_unit is can or carton");
  }
  const supplier = get("supplier") || null;
  return {
    payload: {
      name,
      sku,
      material_type: materialType,
      unit,
      purchase_unit: purchaseUnit,
      pack_size: Number.isFinite(packSize) && packSize > 0 ? packSize : null,
      unit_cost: Number.isFinite(unitCost) ? unitCost : null,
      conversion_factor: Number.isFinite(conversionFactor) ? conversionFactor : 1,
      yield_pct: Number.isFinite(yieldPct) ? yieldPct : 100,
      status,
      estimated_monthly_usage: Number.isFinite(monthlyUsage) ? monthlyUsage : null,
      supplier,
    },
    errors,
  };
}

async function importMaterials(req, res) {
  const restaurantId = req.restaurant_id;
  const body = req.body || {};
  let rawRows = [];
  if (Array.isArray(body.rows)) rawRows = body.rows;
  else if (typeof body.csv === "string") rawRows = parseCsvText(body.csv);
  if (!rawRows.length) {
    return res.status(400).json({ error: { code: "validation_error", message: "rows or csv is required" } });
  }
  if (rawRows.length > 1000) {
    return res.status(400).json({ error: { code: "validation_error", message: "too many rows (max 1000)" } });
  }
  const rows = rawRows.map((raw, index) => {
    const normalized = normalizeImportRow(raw);
    return { index, ...normalized.payload, valid: normalized.errors.length === 0, errors: normalized.errors };
  });
  const validRows = rows.filter((row) => row.valid);
  if (body.commit !== true) {
    return res.json({
      preview: rows,
      total: rows.length,
      valid_count: validRows.length,
      invalid_count: rows.length - validRows.length,
    });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let branchId = null;
    try {
      branchId = await resolveBranchId(restaurantId, body.branch_id, req, client);
    } catch (err) {
      await client.query("ROLLBACK");
      return sendError(res, req, err);
    }
    let created = 0;
    // Rows that failed validation were not inserted; count them as failed too so
    // the commit report matches the preview totals.
    const errors = rows
      .filter((row) => !row.valid)
      .map((row) => ({ index: row.index, name: row.name || "", error: row.errors.join("; ") }));
    for (const row of validRows) {
      const p = row;
      try {
        await client.query("SAVEPOINT mat_import_row");
        const dupName = await client.query(
          "SELECT 1 FROM inventory_items WHERE restaurant_id = $1 AND LOWER(name) = LOWER($2) LIMIT 1",
          [restaurantId, p.name]
        );
        if (dupName.rows.length) {
          await client.query("ROLLBACK TO SAVEPOINT mat_import_row");
          errors.push({ index: row.index, name: p.name, error: "an item with this name already exists" });
          continue;
        }
        if (p.sku) {
          const dupSku = await client.query(
            "SELECT 1 FROM inventory_items WHERE restaurant_id = $1 AND LOWER(sku) = LOWER($2) LIMIT 1",
            [restaurantId, p.sku]
          );
          if (dupSku.rows.length) {
            await client.query("ROLLBACK TO SAVEPOINT mat_import_row");
            errors.push({ index: row.index, name: p.name, error: "an item with this sku already exists" });
            continue;
          }
        }
        const inserted = await client.query(
          `INSERT INTO inventory_items
             (restaurant_id, name, sku, unit, quantity, min_quantity, unit_cost, yield_pct,
              purchase_unit, pack_size, conversion_factor, supplier, branch_id,
              material_type, status, estimated_monthly_usage)
           VALUES ($1,$2,$3,$4,0,0,$5,$6,$7,$8,$9,$10,NULL,$11,$12,$13)
           RETURNING id`,
          [
            restaurantId,
            p.name,
            p.sku,
            p.unit,
            p.unit_cost,
            p.yield_pct,
            p.purchase_unit || p.unit,
            p.pack_size,
            p.conversion_factor,
            p.supplier,
            p.material_type,
            p.status,
            p.estimated_monthly_usage,
          ]
        );
        if (branchId) await lockStock(client, restaurantId, inserted.rows[0].id, branchId);
        await client.query("RELEASE SAVEPOINT mat_import_row");
        created += 1;
      } catch (err) {
        await client.query("ROLLBACK TO SAVEPOINT mat_import_row").catch(() => {});
        errors.push({ index: row.index, name: p.name, error: err.message || "insert failed" });
      }
    }
    await client.query("COMMIT");
    res.json({ created, failed: errors.length, errors, total: rows.length });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    sendError(res, req, err);
  } finally {
    client.release();
  }
}

function importMaterialsTemplate(req, res) {
  const header = ["name", "sku", "material_type", "unit", "purchase_unit", "pack_size", "unit_cost", "conversion_factor", "yield_pct", "status", "estimated_monthly_usage", "supplier"];
  const sample = ["Sample Material", "SKU1", "food", "kg", "kg", "", "10", "1", "100", "active", "5", "Supplier"];
  const csv = header.join(",") + "\n" + sample.join(",") + "\n";
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="materials-template.csv"');
  res.send(csv);
}

module.exports = {
  updateInventoryItem,
  listInventory,
  listStock,
  updateStockSettings,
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
  listInventoryCounts,
  createInventoryCount,
  getInventoryCount,
  updateInventoryCount,
  postInventoryCount,
  cancelInventoryCount,
  supplierPerformance,
  runReorderCheck,
  createReorderDrafts,
  inventoryForecast,
  inventorySuggestions,
  createSuggestionsOrder,
  listLots,
  expireLots,
  expireExpiredLots,
  runExpirySweep,
  materialsKpi,
  deleteInventoryItem,
  wasteReport,
  listInventoryCategories,
  createInventoryCategory,
  importMaterials,
  importMaterialsTemplate,
  deleteInventoryCategory,
};

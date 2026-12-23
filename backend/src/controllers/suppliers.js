"use strict";

/**
 * Atlas phase 8 — suppliers and price history.
 *
 * A supplier row is the single place a name, phone or email lives. Each
 * material can point at one supplier, and every received purchase order writes
 * what that supplier charged for that material into `supplier_prices`. The
 * latest row is the current price, and the list of rows is the history.
 *
 * Nothing here changes stock or money: the receive path already writes the lot
 * at the received cost; this module records the same number for the supplier.
 */

const { pool } = require("../db/pool");
const { handleError } = require("../lib/http-error");

const MAX_NAME = 120;

function money4(value) {
  return Math.round(Number(value || 0) * 10000) / 10000;
}

async function listSuppliers(req, res) {
  try {
    const result = await pool.query(
      `SELECT s.id, s.name, s.phone, s.email, s.notes, s.is_active, s.created_at,
              (SELECT COUNT(*)::int FROM inventory_items i
                WHERE i.restaurant_id = s.restaurant_id AND i.supplier_id = s.id) AS item_count,
              (SELECT COUNT(*)::int FROM supplier_prices p
                WHERE p.restaurant_id = s.restaurant_id AND p.supplier_id = s.id) AS price_rows,
              (SELECT p.unit_cost FROM supplier_prices p
                WHERE p.restaurant_id = s.restaurant_id AND p.supplier_id = s.id
                ORDER BY p.recorded_at DESC LIMIT 1) AS last_price
         FROM suppliers s
        WHERE s.restaurant_id = $1
        ORDER BY s.is_active DESC, s.name`,
      [req.restaurant_id]
    );
    res.json({
      suppliers: result.rows.map((row) => ({
        ...row,
        last_price: row.last_price == null ? null : Number(row.last_price),
      })),
    });
  } catch (err) {
    handleError(res, err, req);
  }
}

function parseSupplierBody(body) {
  const name = String((body && body.name) || "").trim();
  if (!name || name.length > MAX_NAME) return null;
  return {
    name,
    phone: body.phone ? String(body.phone).trim().slice(0, 30) : null,
    email: body.email ? String(body.email).trim().slice(0, 320) : null,
    notes: body.notes ? String(body.notes).trim().slice(0, 500) : null,
  };
}

async function createSupplier(req, res) {
  const data = parseSupplierBody(req.body);
  if (!data) {
    return res
      .status(400)
      .json({ error: { code: "validation_error", message: "name is required" } });
  }
  try {
    const result = await pool.query(
      `INSERT INTO suppliers (restaurant_id, name, phone, email, notes)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (restaurant_id, lower(name)) DO NOTHING
       RETURNING id, name, phone, email, notes, is_active, created_at`,
      [req.restaurant_id, data.name, data.phone, data.email, data.notes]
    );
    if (result.rows.length === 0) {
      const existing = await pool.query(
        "SELECT id, name, phone, email, notes, is_active, created_at FROM suppliers WHERE restaurant_id = $1 AND lower(name) = lower($2)",
        [req.restaurant_id, data.name]
      );
      return res.json({ supplier: existing.rows[0], duplicate: true });
    }
    res.status(201).json({ supplier: result.rows[0], duplicate: false });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function updateSupplier(req, res) {
  const { name, phone, email, notes, is_active } = req.body || {};
  const sets = [];
  const params = [];
  const push = (sql, value) => {
    params.push(value);
    sets.push(`${sql} = $${params.length}`);
  };
  if (name !== undefined) {
    const clean = String(name).trim();
    if (!clean || clean.length > MAX_NAME) {
      return res
        .status(400)
        .json({ error: { code: "validation_error", message: "invalid name" } });
    }
    push("name", clean);
  }
  if (phone !== undefined) push("phone", phone ? String(phone).trim().slice(0, 30) : null);
  if (email !== undefined) push("email", email ? String(email).trim().slice(0, 320) : null);
  if (notes !== undefined) push("notes", notes ? String(notes).trim().slice(0, 500) : null);
  if (is_active !== undefined) push("is_active", is_active === true);
  if (sets.length === 0) {
    return res.status(400).json({ error: { code: "validation_error", message: "nothing to update" } });
  }
  params.push(req.params.id, req.restaurant_id);
  try {
    const result = await pool.query(
      `UPDATE suppliers SET ${sets.join(", ")}
        WHERE id = $${params.length - 1} AND restaurant_id = $${params.length}
        RETURNING id, name, phone, email, notes, is_active`,
      params
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "supplier not found" } });
    }
    res.json({ supplier: result.rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: { code: "conflict", message: "supplier name already exists" } });
    }
    handleError(res, err, req);
  }
}

/**
 * GET /api/inventory/supplier-prices?item_id=&supplier_id=&limit=
 * The price history, newest first, with the material and supplier names.
 */
async function listSupplierPrices(req, res) {
  const { item_id: itemId, supplier_id: supplierId } = req.query;
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const params = [req.restaurant_id];
  let where = "WHERE p.restaurant_id = $1";
  if (itemId) {
    params.push(itemId);
    where += ` AND p.inventory_item_id = $${params.length}::uuid`;
  }
  if (supplierId) {
    params.push(supplierId);
    where += ` AND p.supplier_id = $${params.length}::uuid`;
  }
  params.push(limit);
  try {
    const result = await pool.query(
      `SELECT p.id, p.inventory_item_id, i.name AS item_name, i.unit,
              p.supplier_id, s.name AS supplier_name,
              p.unit_cost, p.source, p.purchase_order_id, p.recorded_at
         FROM supplier_prices p
         JOIN inventory_items i ON i.id = p.inventory_item_id
         JOIN suppliers s ON s.id = p.supplier_id
        ${where}
        ORDER BY p.recorded_at DESC
        LIMIT $${params.length}`,
      params
    );
    res.json({
      prices: result.rows.map((row) => ({ ...row, unit_cost: Number(row.unit_cost) })),
    });
  } catch (err) {
    handleError(res, err, req);
  }
}

/**
 * Find the supplier of a material, or create it from the given name.
 * Used when a material is saved with the old free-text supplier field.
 */
async function supplierIdForName(client, restaurantId, name) {
  const clean = String(name || "").trim();
  if (!clean) return null;
  const found = await client.query(
    "SELECT id FROM suppliers WHERE restaurant_id = $1 AND lower(name) = lower($2)",
    [restaurantId, clean]
  );
  if (found.rows.length > 0) return found.rows[0].id;
  const created = await client.query(
    `INSERT INTO suppliers (restaurant_id, name) VALUES ($1, $2)
     ON CONFLICT (restaurant_id, lower(name)) DO NOTHING
     RETURNING id`,
    [restaurantId, clean.slice(0, MAX_NAME)]
  );
  if (created.rows.length > 0) return created.rows[0].id;
  const again = await client.query(
    "SELECT id FROM suppliers WHERE restaurant_id = $1 AND lower(name) = lower($2)",
    [restaurantId, clean]
  );
  return again.rows[0] ? again.rows[0].id : null;
}

/** Record what a supplier charged for a material at this moment. */
async function recordSupplierPrice(client, { restaurantId, supplierId, itemId, unitCost, poId = null, source = "receipt" }) {
  if (!supplierId || !itemId) return null;
  const cost = Number(unitCost);
  if (!Number.isFinite(cost) || cost < 0) return null;
  const result = await client.query(
    `INSERT INTO supplier_prices
       (restaurant_id, supplier_id, inventory_item_id, unit_cost, source, purchase_order_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, unit_cost, recorded_at`,
    [restaurantId, supplierId, itemId, money4(cost), source, poId]
  );
  return result.rows[0];
}

module.exports = {
  listSuppliers,
  createSupplier,
  updateSupplier,
  listSupplierPrices,
  supplierIdForName,
  recordSupplierPrice,
};

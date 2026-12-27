"use strict";

const { handleError } = require("../lib/http-error");

const { pool } = require("../db/pool");
const { runWithTenant } = require("../db/tenant-context");
const { systemPool } = require("../db/system-pool");
const { recordAudit } = require("../lib/audit");
const { prepEstimatesByItem } = require("./prep-estimate");
const { isTenantArchived, tenantArchived } = require("../services/tenant-status");
const z = require("zod");

const STATIONS = ["kitchen", "bar", "cashier"];

// Editable columns and their audit diff come from one list: a field added here
// is both writable and recorded, and the two can no longer drift apart.
const ITEM_FIELDS = [
  "category_id",
  "name",
  "name_en",
  "description",
  "price",
  "is_available",
  "sort_order",
  "course",
  "course_sort",
  "target_margin_pct",
  "production_unit_id",
  "waste_rate_pct",
  "extra_labor",
  "extra_overhead",
];
const CATEGORY_FIELDS = ["name", "name_en", "station", "production_unit_id", "sort_order"];

/**
 * What actually moved, not what the client sent.
 *
 * An audit row saying "price 15 -> 15" is noise that hides the real change next
 * to it, so only fields whose stored value differs are recorded.
 */
function changedFields(before, after, keys) {
  const changes = {};
  for (const key of keys) {
    const from = before[key];
    const to = after[key];
    if (String(from ?? "") !== String(to ?? "")) {
      changes[key] = { before: from, after: to };
    }
  }
  return changes;
}

/**
 * The unit an item or category is being sent to must be one of this
 * restaurant's active units. Returns the unit row, or null for "no unit".
 * Throws a 400 when the id is not the restaurant's, so one restaurant can
 * never route its menu to another restaurant's printer.
 */
async function loadOwnedUnit(db, restaurantId, unitId) {
  if (!unitId) return null;
  const r = await db.query(
    "SELECT id, station_kind FROM production_units WHERE id = $1 AND restaurant_id = $2 AND is_active = TRUE",
    [unitId, restaurantId]
  );
  if (r.rows.length === 0) {
    const err = new Error("invalid production unit for this restaurant");
    err.status = 400;
    err.code = "validation_error";
    throw err;
  }
  return r.rows[0];
}

function sendUnitError(res, err) {
  if (err && err.status === 400 && err.code === "validation_error") {
    res.status(400).json({ error: { code: "validation_error", message: err.message } });
    return true;
  }
  return false;
}

const categoryCreateSchema = z.object({
  name: z.string().trim().min(1, "name is required"),
  name_en: z.string().trim().optional(),
  station: z.enum(STATIONS).optional(),
  production_unit_id: z.string().guid().nullable().optional(),
  sort_order: z.number().int().optional(),
});

const categoryUpdateSchema = z.object({
  name: z.string().trim().min(1).optional(),
  name_en: z.string().trim().optional(),
  station: z.enum(STATIONS).optional(),
  production_unit_id: z.string().guid().nullable().optional(),
  sort_order: z.number().int().optional(),
});

const itemCreateSchema = z.object({
  category_id: z.string().guid(),
  name: z.string().trim().min(1, "name is required"),
  name_en: z.string().trim().optional(),
  description: z.string().trim().optional(),
  price: z.number().nonnegative(),
  is_available: z.boolean().optional(),
  course: z.string().trim().max(40).nullable().optional(),
  course_sort: z.number().int().optional(),
  target_margin_pct: z.number().min(0).max(99.99).nullable().optional(),
  production_unit_id: z.string().guid().nullable().optional(),
  sort_order: z.number().int().optional(),
  waste_rate_pct: z.number().min(0).max(100).optional(),
  extra_labor: z.number().nonnegative().optional(),
  extra_overhead: z.number().nonnegative().optional(),
});

const itemUpdateSchema = z.object({
  category_id: z.string().guid().optional(),
  name: z.string().trim().min(1).optional(),
  name_en: z.string().trim().optional(),
  description: z.string().trim().optional(),
  price: z.number().nonnegative().optional(),
  is_available: z.boolean().optional(),
  course: z.string().trim().max(40).nullable().optional(),
  course_sort: z.number().int().optional(),
  target_margin_pct: z.number().min(0).max(99.99).nullable().optional(),
  production_unit_id: z.string().guid().nullable().optional(),
  sort_order: z.number().int().optional(),
  waste_rate_pct: z.number().min(0).max(100).optional(),
  extra_labor: z.number().nonnegative().optional(),
  extra_overhead: z.number().nonnegative().optional(),
});

const availabilitySchema = z.object({ is_available: z.boolean() });

/**
 * GET /api/menu - List categories and items (read-only for POS/kitchen)
 */
async function listMenu(req, res) {
  const restaurantId = req.restaurant_id;

  const result = await pool.query(
    `SELECT c.id AS category_id, c.name AS category_name, c.name_en AS category_name_en,
            c.station, c.production_unit_id AS category_unit_id, c.sort_order AS category_sort,
            m.id AS item_id, m.name AS item_name, m.name_en AS item_name_en,
            m.price, m.is_available, m.sort_order AS item_sort,
            m.course, m.course_sort, m.target_margin_pct,
            m.production_unit_id AS item_unit_id,
            m.waste_rate_pct, m.extra_labor, m.extra_overhead,
            -- A recipe whose ingredient prices are known wins. Otherwise the
            -- fixed cost on the item is used: a missing price is not a free plate.
            COALESCE(CASE WHEN v.ingredient_count > 0 AND v.ingredient_cost IS NOT NULL
                          THEN v.ingredient_cost * (1 + COALESCE(m.waste_rate_pct, 0) / 100.0) + COALESCE(m.extra_labor, 0) + COALESCE(m.extra_overhead, 0)
                          ELSE m.cost END, 0)::numeric(12, 2) AS computed_cost,
            COALESCE(v.food_cost, 0)::numeric(12, 2) AS food_cost,
            COALESCE(v.pack_cost, 0)::numeric(12, 2) AS pack_cost
       FROM categories c
       LEFT JOIN menu_items m
         ON m.category_id = c.id
        AND m.restaurant_id = c.restaurant_id
        AND m.is_active = TRUE
       LEFT JOIN v_menu_item_cost v ON v.menu_item_id = m.id
      WHERE c.restaurant_id = $1 AND c.is_active = TRUE
      ORDER BY c.sort_order, c.id, m.course_sort, m.sort_order, m.id`,
    [restaurantId]
  );

  const grouped = {};
  const prepEstimates = await prepEstimatesByItem(restaurantId);
  for (const row of result.rows) {
    if (!grouped[row.category_id]) {
      grouped[row.category_id] = {
        id: row.category_id,
        name: row.category_name,
        name_en: row.category_name_en,
        station: row.station,
        production_unit_id: row.category_unit_id || null,
        sort_order: row.category_sort,
        items: [],
      };
    }
    if (row.item_id) {
      const estimate = prepEstimates.get(row.item_id);
      grouped[row.category_id].items.push({
        id: row.item_id,
        name: row.item_name,
        name_en: row.item_name_en,
        price: row.price,
        prep_minutes: estimate ? estimate.prep_minutes : null,
        production_unit_id: row.item_unit_id || null,
        computed_cost: Number(row.computed_cost || 0),
        food_cost: Number(row.food_cost || 0),
        pack_cost: Number(row.pack_cost || 0),
        waste_rate_pct: Number(row.waste_rate_pct || 0),
        extra_labor: Number(row.extra_labor || 0),
        extra_overhead: Number(row.extra_overhead || 0),
        is_available: row.is_available,
        sort_order: row.item_sort,
        course: row.course || null,
        course_sort: row.course_sort || 0,
        target_margin_pct:
          row.target_margin_pct == null ? null : Number(row.target_margin_pct),
      });
    }
  }

  res.json({ categories: Object.values(grouped) });
}

async function createCategory(req, res) {
  const parsed = categoryCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid input", details: parsed.error.format() } });
  }
  const data = parsed.data;
  try {
    const unit = await loadOwnedUnit(pool, req.restaurant_id, data.production_unit_id);
    // The unit decides the legacy station unless the caller named one explicitly.
    const station = data.station || (unit ? unit.station_kind : "kitchen");
    const insert = await pool.query(
      `INSERT INTO categories (restaurant_id, name, name_en, station, sort_order, production_unit_id)
       VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING id, name, name_en, station, production_unit_id, sort_order, is_active`,
      [req.restaurant_id, data.name, data.name_en || null, station, data.sort_order || 0, unit ? unit.id : null]
    );
    res.status(201).json({ category: insert.rows[0] });
  } catch (err) {
    if (sendUnitError(res, err)) return;
    if (err.code === "23505") {
      return res.status(409).json({ error: { code: "conflict", message: "category name already exists" } });
    }
    handleError(res, err, req);
  }
}

async function updateCategory(req, res) {
  const { id } = req.params;
  const parsed = categoryUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid input", details: parsed.error.format() } });
  }
  const data = parsed.data;
  try {
    const unit = await loadOwnedUnit(pool, req.restaurant_id, data.production_unit_id);
    if (unit && data.station === undefined) data.station = unit.station_kind;
  } catch (err) {
    if (sendUnitError(res, err)) return;
    return handleError(res, err, req);
  }
  const fields = [];
  const values = [];
  let idx = 1;
  for (const key of CATEGORY_FIELDS) {
    if (data[key] !== undefined) {
      fields.push(`${key} = $${idx}`);
      values.push(data[key] === "" ? null : data[key]);
      idx++;
    }
  }
  if (fields.length === 0) {
    return res.status(400).json({ error: { code: "validation_error", message: "no fields to update" } });
  }
  fields.push("updated_at = now()");
  values.push(id, req.restaurant_id);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const before = await client.query(
      `SELECT ${CATEGORY_FIELDS.join(", ")}, id, is_active
         FROM categories WHERE id = $1 AND restaurant_id = $2 FOR UPDATE`,
      [id, req.restaurant_id]
    );
    if (before.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "category not found" } });
    }

    const update = await client.query(
      `UPDATE categories SET ${fields.join(", ")}
        WHERE id = $${idx} AND restaurant_id = $${idx + 1}
        RETURNING id, name, name_en, station, production_unit_id, sort_order, is_active`,
      values
    );
    const after = update.rows[0];
    const changes = changedFields(before.rows[0], after, CATEGORY_FIELDS);
    if (Object.keys(changes).length > 0) {
      await recordAudit(client, {
        restaurant_id: req.restaurant_id,
        user: req.user,
        action: "category.updated",
        entity_type: "category",
        entity_id: id,
        details: { name: after.name, changes },
      });
    }
    await client.query("COMMIT");
    res.json({ category: after });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    if (err.code === "23505") {
      return res.status(409).json({ error: { code: "conflict", message: "category name already exists" } });
    }
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

async function deleteCategory(req, res) {
  const { id } = req.params;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const before = await client.query(
      "SELECT id, name, is_active FROM categories WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
      [id, req.restaurant_id]
    );
    if (before.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "category not found" } });
    }
    const update = await client.query(
      "UPDATE categories SET is_active = FALSE, updated_at = now() WHERE id = $1 AND restaurant_id = $2 RETURNING is_active",
      [id, req.restaurant_id]
    );
    await client.query(
      "UPDATE menu_items SET is_active = FALSE, is_available = FALSE, updated_at = now() WHERE category_id = $1 AND restaurant_id = $2",
      [id, req.restaurant_id]
    );

    // A category taken off the menu takes its items with it: one entry that says
    // so is what explains a list of items disappearing from the till.
    const changes = changedFields(before.rows[0], update.rows[0], ["is_active"]);
    if (Object.keys(changes).length > 0) {
      await recordAudit(client, {
        restaurant_id: req.restaurant_id,
        user: req.user,
        action: "category.deactivated",
        entity_type: "category",
        entity_id: id,
        details: { name: before.rows[0].name, changes },
      });
    }

    await client.query("COMMIT");
    res.json({ message: "category deactivated" });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

async function createMenuItem(req, res) {
  const parsed = itemCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid input", details: parsed.error.format() } });
  }
  const data = parsed.data;
  try {
    const category = await pool.query(
      "SELECT id FROM categories WHERE id = $1 AND restaurant_id = $2 AND is_active = TRUE",
      [data.category_id, req.restaurant_id]
    );
    if (category.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "category not found" } });
    }
    const unit = await loadOwnedUnit(pool, req.restaurant_id, data.production_unit_id);
    const insert = await pool.query(
      `INSERT INTO menu_items (restaurant_id, category_id, name, name_en, description, price, is_available, sort_order, course, course_sort, target_margin_pct, production_unit_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING id, category_id, name, name_en, description, price, is_available, sort_order,
                 course, course_sort, target_margin_pct, production_unit_id`,
      [
        req.restaurant_id,
        data.category_id,
        data.name,
        data.name_en || null,
        data.description || null,
        data.price,
        data.is_available !== false,
        data.sort_order || 0,
        data.course || null,
        data.course_sort || 0,
        data.target_margin_pct ?? null,
        unit ? unit.id : null,
      ]
    );
    res.status(201).json({ item: insert.rows[0] });
  } catch (err) {
    if (sendUnitError(res, err)) return;
    handleError(res, err, req);
  }
}

async function updateMenuItem(req, res) {
  const { id } = req.params;
  const parsed = itemUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid input", details: parsed.error.format() } });
  }
  const data = parsed.data;
  try {
    await loadOwnedUnit(pool, req.restaurant_id, data.production_unit_id);
  } catch (err) {
    if (sendUnitError(res, err)) return;
    return handleError(res, err, req);
  }
  const fields = [];
  const values = [];
  let idx = 1;
  for (const key of ITEM_FIELDS) {
    if (data[key] !== undefined) {
      fields.push(`${key} = $${idx}`);
      values.push(data[key] === "" ? null : data[key]);
      idx++;
    }
  }
  if (fields.length === 0) {
    return res.status(400).json({ error: { code: "validation_error", message: "no fields to update" } });
  }
  fields.push("updated_at = now()");
  values.push(id, req.restaurant_id);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Locked, so the "before" the audit records is the row this update replaced
    // even when two managers repricing at once.
    const before = await client.query(
      `SELECT ${ITEM_FIELDS.join(", ")}, id, is_active
         FROM menu_items WHERE id = $1 AND restaurant_id = $2 FOR UPDATE`,
      [id, req.restaurant_id]
    );
    if (before.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "menu item not found" } });
    }

    if (data.category_id) {
      const category = await client.query(
        "SELECT id FROM categories WHERE id = $1 AND restaurant_id = $2 AND is_active = TRUE",
        [data.category_id, req.restaurant_id]
      );
      if (category.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: { code: "not_found", message: "category not found" } });
      }
    }

    const update = await client.query(
      `UPDATE menu_items SET ${fields.join(", ")}
        WHERE id = $${idx} AND restaurant_id = $${idx + 1}
        RETURNING id, category_id, name, name_en, description, price, is_available, sort_order,
                  course, course_sort, target_margin_pct,
                  production_unit_id, waste_rate_pct, extra_labor, extra_overhead`,
      values
    );
    const after = update.rows[0];

    // A price is the number the whole shift is paid against: the old and the new
    // one go in the log, in the same transaction as the change itself.
    const changes = changedFields(before.rows[0], after, ITEM_FIELDS);
    if (Object.keys(changes).length > 0) {
      await recordAudit(client, {
        restaurant_id: req.restaurant_id,
        user: req.user,
        action: "menu_item.updated",
        entity_type: "menu_item",
        entity_id: id,
        details: { name: after.name, category_id: after.category_id, changes },
      });
    }

    await client.query("COMMIT");
    res.json({ item: after });
    // A new price is exactly when a margin can break. Best-effort: the price is
    // already saved, and a failed check can be run again from the menu screen.
    require("./margin")
      .checkMargins(req.restaurant_id)
      .catch(() => {});
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

async function deleteMenuItem(req, res) {
  const { id } = req.params;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const before = await client.query(
      "SELECT id, name, price, is_active, is_available FROM menu_items WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
      [id, req.restaurant_id]
    );
    if (before.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "menu item not found" } });
    }
    const update = await client.query(
      `UPDATE menu_items SET is_active = FALSE, is_available = FALSE, updated_at = now()
        WHERE id = $1 AND restaurant_id = $2 RETURNING is_active, is_available`,
      [id, req.restaurant_id]
    );
    const changes = changedFields(before.rows[0], update.rows[0], ["is_active", "is_available"]);
    if (Object.keys(changes).length > 0) {
      await recordAudit(client, {
        restaurant_id: req.restaurant_id,
        user: req.user,
        action: "menu_item.deactivated",
        entity_type: "menu_item",
        entity_id: id,
        details: { name: before.rows[0].name, changes },
      });
    }
    await client.query("COMMIT");
    res.json({ message: "menu item deactivated" });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

/**
 * PATCH /api/menu/items/:id/availability - the sold-out switch.
 *
 * Line staff (kitchen included) may use it without touching prices, and the
 * new state is pushed to every till in the restaurant after the commit.
 */
async function setItemAvailability(req, res) {
  const { id } = req.params;
  const parsed = availabilitySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: { code: "validation_error", message: "is_available must be a boolean" },
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const before = await client.query(
      "SELECT id, name, is_available, is_active FROM menu_items WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
      [id, req.restaurant_id]
    );
    if (before.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "menu item not found" } });
    }
    if (!before.rows[0].is_active) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: { code: "conflict", message: "menu item is not active" } });
    }

    const update = await client.query(
      `UPDATE menu_items SET is_available = $1, updated_at = now()
        WHERE id = $2 AND restaurant_id = $3
        RETURNING id, name, price, is_available, is_active, updated_at`,
      [parsed.data.is_available, id, req.restaurant_id]
    );
    const after = update.rows[0];

    const changes = changedFields(before.rows[0], after, ["is_available"]);
    if (Object.keys(changes).length > 0) {
      await recordAudit(client, {
        restaurant_id: req.restaurant_id,
        user: req.user,
        action: "menu_item.availability",
        entity_type: "menu_item",
        entity_id: id,
        details: { name: after.name, changes },
      });
    }

    await client.query("COMMIT");

    try {
      const { fanout } = require("../ws/fanout");
      fanout.publish(`restaurant:${req.restaurant_id}`, {
        type: "menu.item.availability",
        item_id: after.id,
        name: after.name,
        is_available: after.is_available,
        updated_at: after.updated_at,
        restaurant_id: req.restaurant_id,
      });
    } catch (e) {
      // WebSocket broadcast is optional (not available in tests); ignore.
    }

    res.json({ item: after });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u;

/**
 * GET /api/menu/public - customer-facing menu (no auth), for QR self-ordering.
 *
 * Resolves the restaurant from ?table_id (preferred, via the table) or
 * ?restaurant_id. Only available items are returned.
 */
async function publicMenu(req, res) {
  const tableId = req.query.table_id || req.query.table;
  const restaurantParam = req.query.restaurant_id || req.query.restaurant;
  let restaurantId = restaurantParam;
  let tableNumber = null;

  if (tableId) {
    if (!UUID_RE.test(tableId)) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid table_id" } });
    }
    // Public route: resolve the tenant from the table before it is known.
    const t = await systemPool.query("SELECT restaurant_id, table_number FROM tables WHERE id = $1", [tableId]);
    if (t.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "table not found" } });
    }
    restaurantId = t.rows[0].restaurant_id;
    tableNumber = t.rows[0].table_number;
  }

  if (!restaurantId || !UUID_RE.test(restaurantId)) {
    return res.status(400).json({
      error: { code: "validation_error", message: "restaurant_id or table_id is required" },
    });
  }

  if (await isTenantArchived(restaurantId)) {
    return tenantArchived(res);
  }

  await runWithTenant(restaurantId, () =>
    publicMenuForRestaurant(res, restaurantId, tableId, tableNumber)
  );
}

async function publicMenuForRestaurant(res, restaurantId, tableId, tableNumber) {
  const result = await pool.query(
    `SELECT c.id AS category_id, c.name AS category_name, c.name_en AS category_name_en,
            c.station, c.sort_order AS category_sort,
            m.id AS item_id, m.name AS item_name, m.name_en AS item_name_en,
            m.description, m.price, m.is_available, m.sort_order AS item_sort
       FROM categories c
       LEFT JOIN menu_items m
         ON m.category_id = c.id
        AND m.restaurant_id = c.restaurant_id
        AND m.is_active = TRUE
        AND m.is_available = TRUE
      WHERE c.restaurant_id = $1 AND c.is_active = TRUE
      ORDER BY c.sort_order, c.id, m.sort_order, m.id`,
    [restaurantId]
  );

  const grouped = {};
  const prepEstimates = await prepEstimatesByItem(restaurantId);
  for (const row of result.rows) {
    if (!grouped[row.category_id]) {
      grouped[row.category_id] = {
        id: row.category_id,
        name: row.category_name,
        name_en: row.category_name_en,
        station: row.station,
        sort_order: row.category_sort,
        items: [],
      };
    }
    if (row.item_id) {
      const estimate = prepEstimates.get(row.item_id);
      grouped[row.category_id].items.push({
        id: row.item_id,
        name: row.item_name,
        name_en: row.item_name_en,
        description: row.description,
        price: row.price,
        prep_minutes: estimate ? estimate.prep_minutes : null,
        sort_order: row.item_sort,
      });
    }
  }

  // Drop categories with no available items to keep the customer view clean.
  const categories = Object.values(grouped).filter((c) => c.items.length > 0);
  res.json({
    restaurant_id: restaurantId,
    table_id: tableId || null,
    table_number: tableNumber,
    categories,
  });
}

function isUuid(v) {
  return typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

async function listBranchPrices(req, res) {
  const restaurantId = req.restaurant_id;
  const itemId = String(req.params.id || "").trim();
  if (!isUuid(itemId)) return res.status(400).json({ error: { code: "validation_error", message: "invalid item id" } });
  try {
    const result = await pool.query(
      `SELECT b.id AS branch_id, b.name AS branch_name, p.price
         FROM branches b
         LEFT JOIN menu_item_branch_prices p
           ON p.branch_id = b.id AND p.menu_item_id = $2 AND p.restaurant_id = $1
        WHERE b.restaurant_id = $1
        ORDER BY b.is_default DESC, b.name`,
      [restaurantId, itemId]
    );
    res.json({ branch_prices: result.rows.map((r) => ({
      branch_id: r.branch_id,
      branch_name: r.branch_name,
      price: r.price != null ? Number(r.price) : null,
    })) });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function setBranchPrice(req, res) {
  const restaurantId = req.restaurant_id;
  const itemId = String(req.params.id || "").trim();
  const branchId = String(req.params.branchId || "").trim();
  if (!isUuid(itemId) || !isUuid(branchId)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  }
  const price = Number(req.body && req.body.price);
  if (!Number.isFinite(price) || price < 0) {
    return res.status(400).json({ error: { code: "validation_error", message: "price must be a non-negative number" } });
  }
  try {
    const branchCheck = await pool.query(
      "SELECT 1 FROM branches WHERE id = $1 AND restaurant_id = $2",
      [branchId, restaurantId]
    );
    if (branchCheck.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "branch not found" } });
    }
    const itemCheck = await pool.query(
      "SELECT 1 FROM menu_items WHERE id = $1 AND restaurant_id = $2",
      [itemId, restaurantId]
    );
    if (itemCheck.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "menu item not found" } });
    }
    await pool.query(
      `INSERT INTO menu_item_branch_prices (restaurant_id, menu_item_id, branch_id, price, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (restaurant_id, menu_item_id, branch_id)
       DO UPDATE SET price = EXCLUDED.price, updated_at = now()`,
      [restaurantId, itemId, branchId, price]
    );
    res.json({ ok: true, menu_item_id: itemId, branch_id: branchId, price });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function deleteBranchPrice(req, res) {
  const restaurantId = req.restaurant_id;
  const itemId = String(req.params.id || "").trim();
  const branchId = String(req.params.branchId || "").trim();
  if (!isUuid(itemId) || !isUuid(branchId)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid id" } });
  }
  try {
    const r = await pool.query(
      "DELETE FROM menu_item_branch_prices WHERE restaurant_id = $1 AND menu_item_id = $2 AND branch_id = $3",
      [restaurantId, itemId, branchId]
    );
    if (r.rowCount === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "branch price not found" } });
    }
    res.json({ ok: true });
  } catch (err) {
    handleError(res, err, req);
  }
}

module.exports = {
  listMenu,
  publicMenu,
  createCategory,
  updateCategory,
  deleteCategory,
  createMenuItem,
  updateMenuItem,
  deleteMenuItem,
  setItemAvailability,
  listBranchPrices,
  setBranchPrice,
  deleteBranchPrice,
};
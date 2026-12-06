"use strict";

const { pool } = require("../db/pool");
const { recordAudit } = require("../lib/audit");
const z = require("zod");

const STATIONS = ["kitchen", "bar", "cashier"];

const AUDITED_ITEM_FIELDS = [
  "category_id",
  "name",
  "name_en",
  "description",
  "price",
  "is_available",
  "sort_order",
];
const AUDITED_CATEGORY_FIELDS = ["name", "name_en", "station", "sort_order"];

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

const categoryCreateSchema = z.object({
  name: z.string().trim().min(1, "name is required"),
  name_en: z.string().trim().optional(),
  station: z.enum(STATIONS).optional(),
  sort_order: z.number().int().optional(),
});

const categoryUpdateSchema = z.object({
  name: z.string().trim().min(1).optional(),
  name_en: z.string().trim().optional(),
  station: z.enum(STATIONS).optional(),
  sort_order: z.number().int().optional(),
});

const itemCreateSchema = z.object({
  category_id: z.string().uuid(),
  name: z.string().trim().min(1, "name is required"),
  name_en: z.string().trim().optional(),
  description: z.string().trim().optional(),
  price: z.number().nonnegative(),
  is_available: z.boolean().optional(),
  sort_order: z.number().int().optional(),
});

const itemUpdateSchema = z.object({
  category_id: z.string().uuid().optional(),
  name: z.string().trim().min(1).optional(),
  name_en: z.string().trim().optional(),
  description: z.string().trim().optional(),
  price: z.number().nonnegative().optional(),
  is_available: z.boolean().optional(),
  sort_order: z.number().int().optional(),
});

/**
 * GET /api/menu - List categories and items (read-only for POS/kitchen)
 */
async function listMenu(req, res) {
  const restaurantId = req.restaurant_id;

  const result = await pool.query(
    `SELECT c.id AS category_id, c.name AS category_name, c.name_en AS category_name_en,
            c.station, c.sort_order AS category_sort,
            m.id AS item_id, m.name AS item_name, m.name_en AS item_name_en,
            m.price, m.is_available, m.sort_order AS item_sort
       FROM categories c
       LEFT JOIN menu_items m
         ON m.category_id = c.id
        AND m.restaurant_id = c.restaurant_id
        AND m.is_active = TRUE
      WHERE c.restaurant_id = $1 AND c.is_active = TRUE
      ORDER BY c.sort_order, c.id, m.sort_order, m.id`,
    [restaurantId]
  );

  const grouped = {};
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
      grouped[row.category_id].items.push({
        id: row.item_id,
        name: row.item_name,
        name_en: row.item_name_en,
        price: row.price,
        is_available: row.is_available,
        sort_order: row.item_sort,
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
    const insert = await pool.query(
      `INSERT INTO categories (restaurant_id, name, name_en, station, sort_order)
       VALUES ($1,$2,$3,$4,$5)
       RETURNING id, name, name_en, station, sort_order, is_active`,
      [req.restaurant_id, data.name, data.name_en || null, data.station || "kitchen", data.sort_order || 0]
    );
    res.status(201).json({ category: insert.rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: { code: "conflict", message: "category name already exists" } });
    }
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

async function updateCategory(req, res) {
  const { id } = req.params;
  const parsed = categoryUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid input", details: parsed.error.format() } });
  }
  const data = parsed.data;
  const fields = [];
  const values = [];
  let idx = 1;
  for (const key of ["name", "name_en", "station", "sort_order"]) {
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
      `SELECT id, name, name_en, station, sort_order, is_active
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
        RETURNING id, name, name_en, station, sort_order, is_active`,
      values
    );
    const after = update.rows[0];
    const changes = changedFields(before.rows[0], after, AUDITED_CATEGORY_FIELDS);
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
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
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
    await client.query(
      "UPDATE categories SET is_active = FALSE, updated_at = now() WHERE id = $1 AND restaurant_id = $2",
      [id, req.restaurant_id]
    );
    await client.query(
      "UPDATE menu_items SET is_active = FALSE, is_available = FALSE, updated_at = now() WHERE category_id = $1 AND restaurant_id = $2",
      [id, req.restaurant_id]
    );

    // A category taken off the menu takes its items with it: one entry that says
    // so is what explains a list of items disappearing from the till.
    if (before.rows[0].is_active) {
      await recordAudit(client, {
        restaurant_id: req.restaurant_id,
        user: req.user,
        action: "category.deactivated",
        entity_type: "category",
        entity_id: id,
        details: { name: before.rows[0].name, changes: { is_active: { before: true, after: false } } },
      });
    }

    await client.query("COMMIT");
    res.json({ message: "category deactivated" });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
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
    const insert = await pool.query(
      `INSERT INTO menu_items (restaurant_id, category_id, name, name_en, description, price, is_available, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING id, category_id, name, name_en, description, price, is_available, sort_order`,
      [
        req.restaurant_id,
        data.category_id,
        data.name,
        data.name_en || null,
        data.description || null,
        data.price,
        data.is_available !== false,
        data.sort_order || 0,
      ]
    );
    res.status(201).json({ item: insert.rows[0] });
  } catch (err) {
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  }
}

async function updateMenuItem(req, res) {
  const { id } = req.params;
  const parsed = itemUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid input", details: parsed.error.format() } });
  }
  const data = parsed.data;
  const fields = [];
  const values = [];
  let idx = 1;
  for (const key of ["category_id", "name", "name_en", "description", "price", "is_available", "sort_order"]) {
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
      `SELECT id, category_id, name, name_en, description, price, is_available, sort_order, is_active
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
        RETURNING id, category_id, name, name_en, description, price, is_available, sort_order`,
      values
    );
    const after = update.rows[0];

    // A price is the number the whole shift is paid against: the old and the new
    // one go in the log, in the same transaction as the change itself.
    const changes = changedFields(before.rows[0], after, AUDITED_ITEM_FIELDS);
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
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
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
    await client.query(
      `UPDATE menu_items SET is_active = FALSE, is_available = FALSE, updated_at = now()
        WHERE id = $1 AND restaurant_id = $2`,
      [id, req.restaurant_id]
    );
    if (before.rows[0].is_active) {
      await recordAudit(client, {
        restaurant_id: req.restaurant_id,
        user: req.user,
        action: "menu_item.deactivated",
        entity_type: "menu_item",
        entity_id: id,
        details: {
          name: before.rows[0].name,
          changes: {
            is_active: { before: true, after: false },
            is_available: { before: before.rows[0].is_available, after: false },
          },
        },
      });
    }
    await client.query("COMMIT");
    res.json({ message: "menu item deactivated" });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  } finally {
    client.release();
  }
}

module.exports = {
  listMenu,
  createCategory,
  updateCategory,
  deleteCategory,
  createMenuItem,
  updateMenuItem,
  deleteMenuItem,
};
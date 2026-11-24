"use strict";

const { pool } = require("../db/pool");
const { withTransaction } = require("../db/tx");
const { badRequest, notFound } = require("../lib/http-error");
const { onDuplicate } = require("../lib/pg-errors");

/* ══ الفئات ══ */
async function listCategories(req, res) {
  const { rows } = await pool.query(
    `SELECT c.id, c.name, c.name_en, c.station, c.sort_order, c.is_active, COUNT(m.id)::int AS items
       FROM categories c LEFT JOIN menu_items m ON m.category_id = c.id AND m.is_active
      WHERE c.restaurant_id = $1 GROUP BY c.id ORDER BY c.sort_order, c.name`,
    [req.restaurant_id]
  );
  res.json({ categories: rows });
}

async function createCategory(req, res) {
  const b = req.body;
  const { rows } = await onDuplicate(
    pool.query(
      `INSERT INTO categories (restaurant_id, name, name_en, station, sort_order) VALUES ($1,$2,$3,$4,$5)
       RETURNING id, name, name_en, station, sort_order, is_active`,
      [req.restaurant_id, b.name, b.name_en ?? null, b.station, b.sort_order]
    ),
    "a category with this name already exists"
  );
  res.status(201).json({ category: rows[0] });
}

/** UPDATE ديناميكي: أسماء الأعمدة من قائمة بيضاء، والقيم parameters. */
function buildUpdate(table, allowed, body, id, restaurantId, returning) {
  const keys = Object.keys(body).filter((k) => allowed.includes(k));
  if (!keys.length) throw badRequest("no fields to update");
  return {
    text: `UPDATE ${table} SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(", ")} WHERE id = $1 AND restaurant_id = $2 RETURNING ${returning}`,
    values: [id, restaurantId, ...keys.map((k) => body[k])],
  };
}

async function updateCategory(req, res) {
  const q = buildUpdate("categories", ["name", "name_en", "station", "sort_order", "is_active"], req.body, req.params.id, req.restaurant_id,
    "id, name, name_en, station, sort_order, is_active");
  const { rows } = await onDuplicate(pool.query(q.text, q.values), "a category with this name already exists");
  if (!rows[0]) throw notFound("category not found");
  res.json({ category: rows[0] });
}

async function reorderCategories(req, res) {
  await withTransaction(async (client) => {
    for (const [i, id] of req.body.ids.entries()) {
      await client.query("UPDATE categories SET sort_order = $3 WHERE id = $1 AND restaurant_id = $2", [id, req.restaurant_id, i]);
    }
  });
  res.json({ reordered: req.body.ids.length });
}

// فئة فيها أصناف تُعطَّل (لا نفقد تاريخها)؛ الفارغة تُحذف فعليًا
async function deleteCategory(req, res) {
  const out = await withTransaction(async (client) => {
    const { rows } = await client.query("SELECT id FROM categories WHERE id = $1 AND restaurant_id = $2 FOR UPDATE", [req.params.id, req.restaurant_id]);
    if (!rows[0]) throw notFound("category not found");
    const items = await client.query("SELECT COUNT(*)::int AS n FROM menu_items WHERE category_id = $1", [req.params.id]);
    if (items.rows[0].n > 0) {
      await client.query("UPDATE categories SET is_active = false WHERE id = $1", [req.params.id]);
      return { deleted: false, deactivated: true };
    }
    await client.query("DELETE FROM categories WHERE id = $1", [req.params.id]);
    return { deleted: true, deactivated: false };
  });
  res.json(out);
}

/* ══ الأصناف ══ */
const ITEM_COLUMNS = `m.id, m.category_id, c.name AS category_name, m.code, m.name, m.name_en, m.description, m.price, m.cost,
  m.is_available, m.is_active, m.image_url, m.sort_order,
  (SELECT COUNT(*) FROM inventory_usage u WHERE u.menu_item_id = m.id)::int AS ingredients_count`;

async function listItems(req, res) {
  const where = ["m.restaurant_id = $1"];
  const params = [req.restaurant_id];
  const add = (cond, v) => { params.push(v); where.push(cond.replaceAll("?", `$${params.length}`)); };
  if (req.query.category_id) add("m.category_id = ?", req.query.category_id);
  if (req.query.q) add("(m.name ILIKE ? OR m.code ILIKE ?)", `%${req.query.q}%`);
  if (req.query.active) add("m.is_active = ?", req.query.active === "true");
  if (req.query.available) add("m.is_available = ?", req.query.available === "true");

  const limit = Math.min(Number(req.query.limit) || 50, 100);
  const page = Math.max(Number(req.query.page) || 1, 1);
  const total = (await pool.query(`SELECT COUNT(*)::int AS n FROM menu_items m WHERE ${where.join(" AND ")}`, params)).rows[0].n;
  const { rows } = await pool.query(
    `SELECT ${ITEM_COLUMNS} FROM menu_items m JOIN categories c ON c.id = m.category_id
      WHERE ${where.join(" AND ")} ORDER BY c.sort_order, m.sort_order, m.name LIMIT ${limit} OFFSET ${(page - 1) * limit}`,
    params
  );
  res.json({ items: rows, page, limit, total });
}

async function assertCategory(client, restaurantId, id) {
  const { rows } = await client.query("SELECT id FROM categories WHERE id = $1 AND restaurant_id = $2", [id, restaurantId]);
  if (!rows[0]) throw badRequest("category not found");
}

/** يستبدل مكوّنات الصنف (وصفته) — صفوف الصنف فقط، لا صفوف الإضافات. */
async function replaceIngredients(client, restaurantId, itemId, ingredients) {
  const ids = ingredients.map((i) => i.inventory_item_id);
  if (new Set(ids).size !== ids.length) throw badRequest("duplicate inventory_item_id in ingredients");
  if (ids.length) {
    const ok = await client.query("SELECT COUNT(*)::int AS n FROM inventory_items WHERE restaurant_id = $1 AND id = ANY($2::uuid[])", [restaurantId, ids]);
    if (ok.rows[0].n !== ids.length) throw badRequest("inventory item not found");
  }
  await client.query("DELETE FROM inventory_usage WHERE menu_item_id = $1 AND modifier_id IS NULL", [itemId]);
  for (const ing of ingredients) {
    await client.query(
      "INSERT INTO inventory_usage (restaurant_id, menu_item_id, inventory_item_id, qty_per_unit) VALUES ($1, $2, $3, $4)",
      [restaurantId, itemId, ing.inventory_item_id, ing.qty_per_unit]
    );
  }
}

async function readItem(db, restaurantId, id) {
  const { rows } = await db.query(`SELECT ${ITEM_COLUMNS} FROM menu_items m JOIN categories c ON c.id = m.category_id WHERE m.id = $1 AND m.restaurant_id = $2`, [id, restaurantId]);
  if (!rows[0]) throw notFound("menu item not found");
  return rows[0];
}

async function createItem(req, res) {
  const b = req.body;
  const item = await withTransaction(async (client) => {
    await assertCategory(client, req.restaurant_id, b.category_id);
    const { rows } = await onDuplicate(
      client.query(
        `INSERT INTO menu_items (restaurant_id, category_id, code, name, name_en, description, price, cost, is_available, image_url, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [req.restaurant_id, b.category_id, b.code ?? null, b.name, b.name_en ?? null, b.description ?? null, b.price, b.cost ?? null,
          b.is_available, b.image_url ?? null, b.sort_order]
      ),
      "an item with this code already exists"
    );
    if (b.ingredients?.length) await replaceIngredients(client, req.restaurant_id, rows[0].id, b.ingredients);
    return readItem(client, req.restaurant_id, rows[0].id);
  });
  res.status(201).json({ item });
}

async function updateItem(req, res) {
  const { ingredients, ...fields } = req.body;
  const item = await withTransaction(async (client) => {
    if (fields.category_id) await assertCategory(client, req.restaurant_id, fields.category_id);
    if (Object.keys(fields).length) {
      const q = buildUpdate("menu_items", ["category_id", "code", "name", "name_en", "description", "price", "cost", "is_available",
        "is_active", "image_url", "sort_order"], fields, req.params.id, req.restaurant_id, "id");
      const { rows } = await onDuplicate(client.query(q.text, q.values), "an item with this code already exists");
      if (!rows[0]) throw notFound("menu item not found");
    } else {
      await readItem(client, req.restaurant_id, req.params.id); // 404 إن لم يوجد
    }
    if (ingredients) await replaceIngredients(client, req.restaurant_id, req.params.id, ingredients);
    return readItem(client, req.restaurant_id, req.params.id);
  });
  res.json({ item });
}

async function toggleItem(req, res) {
  const { rows } = await pool.query(
    "UPDATE menu_items SET is_available = $3 WHERE id = $1 AND restaurant_id = $2 AND is_active RETURNING id, name, is_available",
    [req.params.id, req.restaurant_id, req.body.is_available]
  );
  if (!rows[0]) throw notFound("menu item not found");
  res.json({ item: rows[0] });
}

// صنف له تاريخ في الطلبات يُعطَّل فقط؛ غير المستخدم يُحذف مع روابطه
async function deleteItem(req, res) {
  const out = await withTransaction(async (client) => {
    await readItem(client, req.restaurant_id, req.params.id);
    const used = await client.query("SELECT COUNT(*)::int AS n FROM order_items WHERE menu_item_id = $1", [req.params.id]);
    if (used.rows[0].n > 0) {
      await client.query("UPDATE menu_items SET is_active = false, is_available = false WHERE id = $1", [req.params.id]);
      return { deleted: false, deactivated: true };
    }
    await client.query("DELETE FROM combo_components WHERE parent_item_id = $1 OR component_item_id = $1", [req.params.id]);
    await client.query("DELETE FROM menu_item_modifier_groups WHERE menu_item_id = $1", [req.params.id]);
    await client.query("DELETE FROM inventory_usage WHERE menu_item_id = $1", [req.params.id]);
    await client.query("DELETE FROM menu_items WHERE id = $1", [req.params.id]);
    return { deleted: true, deactivated: false };
  });
  res.json(out);
}

/* ══ الوصفة (مكوّنات الصنف من المخزون) ══ */
async function getRecipe(req, res) {
  await readItem(pool, req.restaurant_id, req.params.id);
  const { rows } = await pool.query(
    `SELECT u.inventory_item_id, i.name, i.unit, u.qty_per_unit
       FROM inventory_usage u JOIN inventory_items i ON i.id = u.inventory_item_id
      WHERE u.menu_item_id = $1 AND u.modifier_id IS NULL ORDER BY i.name`,
    [req.params.id]
  );
  res.json({ ingredients: rows });
}

async function setRecipe(req, res) {
  await withTransaction(async (client) => {
    await readItem(client, req.restaurant_id, req.params.id);
    await replaceIngredients(client, req.restaurant_id, req.params.id, req.body.ingredients);
  });
  res.json({ ingredients: req.body.ingredients.length });
}

module.exports = {
  listCategories, createCategory, updateCategory, reorderCategories, deleteCategory,
  listItems, createItem, updateItem, toggleItem, deleteItem, getRecipe, setRecipe,
};

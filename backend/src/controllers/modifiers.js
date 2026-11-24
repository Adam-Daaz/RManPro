"use strict";

const { pool } = require("../db/pool");
const { withTransaction } = require("../db/tx");
const { badRequest, notFound } = require("../lib/http-error");

const OPTIONS_JSON = `COALESCE(json_agg(json_build_object(
    'id', m.id, 'name', m.name, 'price_delta', m.price_delta, 'is_size', m.is_size,
    'is_available', m.is_available, 'sort_order', m.sort_order
  ) ORDER BY m.sort_order, m.name) FILTER (WHERE m.id IS NOT NULL), '[]')`;

// SET dynamic: يبني UPDATE من الحقول المرسلة فقط (أسماء الأعمدة من قائمة بيضاء، القيم parameters)
function buildUpdate(table, allowed, body, id, restaurantId) {
  const keys = Object.keys(body).filter((k) => allowed.includes(k));
  if (keys.length === 0) throw badRequest("no fields to update");
  const sets = keys.map((k, i) => `${k} = $${i + 3}`).join(", ");
  return {
    text: `UPDATE ${table} SET ${sets} WHERE id = $1 AND restaurant_id = $2 RETURNING *`,
    values: [id, restaurantId, ...keys.map((k) => body[k])],
  };
}

// ── GET /api/menu/modifier-groups ────────────────────────────────────────────
async function listModifierGroups(req, res) {
  const { rows } = await pool.query(
    `SELECT g.id, g.name, g.selection_type, g.min_select, g.max_select, g.required, g.sort_order, ${OPTIONS_JSON} AS modifiers
       FROM modifier_groups g LEFT JOIN modifiers m ON m.group_id = g.id
      WHERE g.restaurant_id = $1 AND g.is_active = true
      GROUP BY g.id ORDER BY g.sort_order, g.name`,
    [req.restaurant_id]
  );
  res.json({ groups: rows });
}

// ── POST /api/menu/modifier-groups ───────────────────────────────────────────
async function createModifierGroup(req, res) {
  const b = req.body;
  const { rows } = await pool.query(
    `INSERT INTO modifier_groups (restaurant_id, name, selection_type, min_select, max_select, required, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [req.restaurant_id, b.name, b.selection_type, b.min_select, b.max_select ?? null, b.required, b.sort_order]
  );
  res.status(201).json({ group: rows[0] });
}

// ── PATCH /api/menu/modifier-groups/:id ──────────────────────────────────────
async function updateModifierGroup(req, res) {
  const q = buildUpdate(
    "modifier_groups",
    ["name", "selection_type", "min_select", "max_select", "required", "sort_order", "is_active"],
    req.body, req.params.id, req.restaurant_id
  );
  const { rows } = await pool.query(q.text, q.values);
  if (!rows[0]) throw notFound("modifier group not found");
  res.json({ group: rows[0] });
}

// ── DELETE /api/menu/modifier-groups/:id (إخفاء، حتى لا تنكسر الطلبات القديمة) ─
async function deleteModifierGroup(req, res) {
  const { rowCount } = await pool.query(
    "UPDATE modifier_groups SET is_active = false WHERE id = $1 AND restaurant_id = $2 AND is_active = true",
    [req.params.id, req.restaurant_id]
  );
  if (!rowCount) throw notFound("modifier group not found");
  res.status(204).send();
}

// ── POST /api/menu/modifier-groups/:id/modifiers ─────────────────────────────
async function addModifierOption(req, res) {
  const g = await pool.query("SELECT id FROM modifier_groups WHERE id = $1 AND restaurant_id = $2 AND is_active = true", [
    req.params.id,
    req.restaurant_id,
  ]);
  if (!g.rows[0]) throw notFound("modifier group not found");
  const b = req.body;
  const { rows } = await pool.query(
    `INSERT INTO modifiers (restaurant_id, group_id, name, price_delta, is_size, is_available, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [req.restaurant_id, req.params.id, b.name, b.price_delta, b.is_size, b.is_available, b.sort_order]
  );
  res.status(201).json({ modifier: rows[0] });
}

// ── PATCH /api/menu/modifiers/:id ────────────────────────────────────────────
async function updateModifierOption(req, res) {
  const q = buildUpdate("modifiers", ["name", "price_delta", "is_size", "is_available", "sort_order"], req.body, req.params.id, req.restaurant_id);
  const { rows } = await pool.query(q.text, q.values);
  if (!rows[0]) throw notFound("modifier not found");
  res.json({ modifier: rows[0] });
}

async function requireItem(db, restaurantId, id) {
  const { rows } = await db.query("SELECT id FROM menu_items WHERE id = $1 AND restaurant_id = $2", [id, restaurantId]);
  if (!rows[0]) throw notFound("menu item not found");
}

// ── POST /api/menu/items/:id/modifier-groups ─────────────────────────────────
async function setItemModifierGroups(req, res) {
  const groups = await withTransaction(async (client) => {
    await requireItem(client, req.restaurant_id, req.params.id);
    const ids = req.body.groups.map((g) => g.group_id);
    if (new Set(ids).size !== ids.length) throw badRequest("duplicate group_id");
    if (ids.length) {
      const ok = await client.query(
        "SELECT COUNT(*)::int AS n FROM modifier_groups WHERE restaurant_id = $1 AND is_active AND id = ANY($2::uuid[])",
        [req.restaurant_id, ids]
      );
      if (ok.rows[0].n !== ids.length) throw badRequest("modifier group not found");
    }
    await client.query("DELETE FROM menu_item_modifier_groups WHERE menu_item_id = $1 AND restaurant_id = $2", [
      req.params.id,
      req.restaurant_id,
    ]);
    for (const [i, g] of req.body.groups.entries()) {
      await client.query(
        `INSERT INTO menu_item_modifier_groups (restaurant_id, menu_item_id, group_id, min_select_override, max_select_override, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [req.restaurant_id, req.params.id, g.group_id, g.min_select_override ?? null, g.max_select_override ?? null, g.sort_order ?? i]
      );
    }
    return req.body.groups.length;
  });
  res.status(201).json({ linked: groups });
}

// ── GET /api/menu/items/:id/modifiers (ما يعرضه الـ POS) ─────────────────────
async function getItemModifiers(req, res) {
  await requireItem(pool, req.restaurant_id, req.params.id);
  const { rows } = await pool.query(
    `SELECT g.id, g.name, g.selection_type, g.required,
            COALESCE(l.min_select_override, g.min_select) AS min_select,
            COALESCE(l.max_select_override, g.max_select) AS max_select,
            COALESCE(json_agg(json_build_object('id', m.id, 'name', m.name, 'price_delta', m.price_delta, 'is_size', m.is_size)
                     ORDER BY m.sort_order, m.name) FILTER (WHERE m.id IS NOT NULL), '[]') AS modifiers
       FROM menu_item_modifier_groups l
       JOIN modifier_groups g ON g.id = l.group_id AND g.is_active
       LEFT JOIN modifiers m ON m.group_id = g.id AND m.is_available
      WHERE l.menu_item_id = $1 AND l.restaurant_id = $2
      GROUP BY g.id, l.id ORDER BY l.sort_order`,
    [req.params.id, req.restaurant_id]
  );
  res.json({ groups: rows });
}

// ── POST /api/menu/items/:id/combo ───────────────────────────────────────────
async function setComboComponents(req, res) {
  const count = await withTransaction(async (client) => {
    await requireItem(client, req.restaurant_id, req.params.id);
    const ids = req.body.components.map((c) => c.component_item_id);
    if (ids.includes(req.params.id)) throw badRequest("a combo cannot contain itself");
    if (ids.length) {
      const ok = await client.query(
        "SELECT COUNT(DISTINCT id)::int AS n FROM menu_items WHERE restaurant_id = $1 AND id = ANY($2::uuid[])",
        [req.restaurant_id, ids]
      );
      if (ok.rows[0].n !== new Set(ids).size) throw badRequest("component item not found");
    }
    await client.query("DELETE FROM combo_components WHERE parent_item_id = $1 AND restaurant_id = $2", [req.params.id, req.restaurant_id]);
    for (const [i, c] of req.body.components.entries()) {
      await client.query(
        `INSERT INTO combo_components (restaurant_id, parent_item_id, component_item_id, qty, is_swappable, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [req.restaurant_id, req.params.id, c.component_item_id, c.qty, c.is_swappable, c.sort_order ?? i]
      );
    }
    return req.body.components.length;
  });
  res.status(201).json({ components: count });
}

module.exports = {
  listModifierGroups, createModifierGroup, updateModifierGroup, deleteModifierGroup,
  addModifierOption, updateModifierOption, setItemModifierGroups, getItemModifiers, setComboComponents,
};

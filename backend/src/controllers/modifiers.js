"use strict";

const { pool } = require("../db/pool");

/**
 * GET /api/menu/modifier-groups - List modifier groups with options
 */
async function listModifierGroups(req, res) {
  const rid = req.restaurant_id;
  const params = rid ? [rid] : [];
  const where = rid ? "WHERE mg.restaurant_id = $1" : "";
  const result = await pool.query(
    `SELECT mg.id, mg.name, mg.selection_type, mg.min_select, mg.max_select, mg.required,
            mg.sort_order, mg.is_active,
            m.id AS modifier_id, m.name AS modifier_name, m.price_delta, m.is_size, m.is_available, m.sort_order AS modifier_sort
       FROM modifier_groups mg
       LEFT JOIN modifiers m ON m.group_id = mg.id
       ${where}
       ORDER BY mg.sort_order, mg.id, m.sort_order, m.id`,
    params
  );

  const groups = {};
  for (const row of result.rows) {
    const groupId = row.id;
    if (!groups[groupId]) {
      groups[groupId] = {
        id: groupId,
        name: row.name,
        selection_type: row.selection_type,
        min_select: row.min_select,
        max_select: row.max_select,
        required: row.required,
        sort_order: row.sort_order,
        is_active: row.is_active,
        modifiers: [],
      };
    }
    if (row.modifier_id && row.modifier_name) {
      groups[groupId].modifiers.push({
        id: row.modifier_id,
        name: row.modifier_name,
        price_delta: row.price_delta,
        is_size: row.is_size,
        is_available: row.is_available,
        sort_order: row.modifier_sort,
      });
    }
  }
  res.json({ groups: Object.values(groups) });
}

/**
 * POST /api/menu/modifier-groups - Create new modifier group
 */
async function createModifierGroup(req, res) {
  const { name, selection_type, min_select, max_select, required, sort_order } = req.body;

  if (!name) {
    return res.status(400).json({
      error: { code: "validation_error", message: "name is required" },
    });
  }

  const result = await pool.query(
    `INSERT INTO modifier_groups (restaurant_id, name, selection_type, min_select, max_select, required, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, name, selection_type, min_select, max_select, required, sort_order, is_active`,
    [
      req.restaurant_id,
      name,
      selection_type || "single",
      required && !(min_select > 0) ? 1 : (min_select != null ? min_select : 0),
      max_select != null ? max_select : (selection_type === "single" ? 1 : null),
      required || false,
      sort_order != null ? sort_order : 0,
    ]
  );

  res.status(201).json({ group: result.rows[0] });
}

/**
 * PATCH /api/menu/modifier-groups/:id - Update modifier group
 */
async function updateModifierGroup(req, res) {
  const { id } = req.params;
  const { name, selection_type, min_select, max_select, required, sort_order, is_active } = req.body;

  const result = await pool.query(
    `UPDATE modifier_groups
        SET name = COALESCE($1, name),
            selection_type = COALESCE($2, selection_type),
            min_select = COALESCE($3, min_select),
            max_select = COALESCE($4, max_select),
            required = COALESCE($5, required),
            sort_order = COALESCE($6, sort_order),
            is_active = COALESCE($7, is_active)
      WHERE id = $8 AND restaurant_id = $9
     RETURNING id, name, selection_type, min_select, max_select, required, sort_order, is_active`,
    [name, selection_type, min_select, max_select, required, sort_order, is_active, id, req.restaurant_id]
  );

  if (result.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "modifier group not found" } });
  }

  res.json({ group: result.rows[0] });
}

/**
 * DELETE /api/menu/modifier-groups/:id - Delete modifier group
 */
async function deleteModifierGroup(req, res) {
  const { id } = req.params;

  const result = await pool.query(
    "DELETE FROM modifier_groups WHERE id = $1 AND restaurant_id = $2 RETURNING id",
    [id, req.restaurant_id]
  );

  if (result.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "modifier group not found" } });
  }

  res.json({ deleted: true });
}

/**
 * POST /api/menu/modifier-groups/:id/modifiers - Add modifier option
 */
async function addModifierOption(req, res) {
  const { id: groupId } = req.params;
  const { name, price_delta, is_size, is_available, sort_order } = req.body;

  if (!name) {
    return res.status(400).json({
      error: { code: "validation_error", message: "name is required" },
    });
  }

  // derive restaurant_id from the group to keep tenant consistency
  const groupResult = await pool.query(
    "SELECT restaurant_id FROM modifier_groups WHERE id = $1",
    [groupId]
  );
  if (groupResult.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "modifier group not found" } });
  }
  const restaurantId = groupResult.rows[0].restaurant_id;

  const result = await pool.query(
    `INSERT INTO modifiers (restaurant_id, group_id, name, price_delta, is_size, is_available, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, name, price_delta, is_size, is_available, sort_order`,
    [
      restaurantId,
      groupId,
      name,
      price_delta != null ? price_delta : 0,
      is_size || false,
      is_available !== false,
      sort_order != null ? sort_order : 0,
    ]
  );

  res.status(201).json({ modifier: result.rows[0] });
}

/**
 * PATCH /api/menu/modifiers/:id - Update modifier option
 */
async function updateModifierOption(req, res) {
  const { id } = req.params;
  const { name, price_delta, is_size, is_available, sort_order } = req.body;

  const result = await pool.query(
    `UPDATE modifiers
        SET name = COALESCE($1, name),
            price_delta = COALESCE($2, price_delta),
            is_size = COALESCE($3, is_size),
            is_available = COALESCE($4, is_available),
            sort_order = COALESCE($5, sort_order)
      WHERE id = $6
     RETURNING id, name, price_delta, is_size, is_available, sort_order`,
    [name, price_delta, is_size, is_available, sort_order, id]
  );

  if (result.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "modifier option not found" } });
  }

  res.json({ modifier: result.rows[0] });
}

/**
 * GET /api/menu/items/:id/modifiers - Get modifiers for a menu item
 */
async function getItemModifiers(req, res) {
  const { id: itemId } = req.params;

  const result = await pool.query(
    `SELECT m.id, m.name, m.price_delta, m.is_size, m.is_available
       FROM menu_item_modifier_groups mim
       JOIN modifiers m ON m.group_id = mim.group_id
      WHERE mim.menu_item_id = $1
      ORDER BY m.sort_order, m.id`,
    [itemId]
  );

  res.json({ modifiers: result.rows });
}

/**
 * POST /api/menu/items/:id/combo - Add combo component
 */
async function addComboComponent(req, res) {
  const { id: itemId } = req.params;
  const { component_item_id, qty, is_swappable, sort_order } = req.body;

  if (!component_item_id) {
    return res.status(400).json({
      error: { code: "validation_error", message: "component_item_id is required" },
    });
  }

  // derive restaurant_id from the parent menu item
  const itemResult = await pool.query(
    "SELECT restaurant_id FROM menu_items WHERE id = $1",
    [itemId]
  );
  if (itemResult.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "menu item not found" } });
  }
  const restaurantId = itemResult.rows[0].restaurant_id;

  const result = await pool.query(
    `INSERT INTO combo_components (restaurant_id, parent_item_id, component_item_id, qty, is_swappable, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, parent_item_id, component_item_id, qty, is_swappable, sort_order`,
    [
      restaurantId,
      itemId,
      component_item_id,
      qty != null ? qty : 1,
      is_swappable !== false,
      sort_order != null ? sort_order : 0,
    ]
  );

  res.status(201).json({ combo: result.rows[0] });
}

module.exports = {
  listModifierGroups,
  createModifierGroup,
  updateModifierGroup,
  deleteModifierGroup,
  addModifierOption,
  updateModifierOption,
  getItemModifiers,
  addComboComponent,
};
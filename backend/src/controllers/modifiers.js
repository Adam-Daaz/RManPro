"use strict";

const { pool } = require("../db/pool");

/**
 * GET /api/menu/modifier-groups - List modifier groups with options
 */
async function listModifierGroups(req, res) {
  const result = await pool.query(
    `SELECT mg.id, mg.name, mg.min_options, mg.max_options, mg.mandatory,
           m.id AS modifier_id, m.name AS modifier_name, m.price_delta, m.is_size, m.available
       FROM modifier_groups mg
       LEFT JOIN order_item_modifiers oim ON oim.modifier_id = m.id
       LEFT JOIN modifiers m ON m.id = mg.id
       ORDER BY mg.id, m.id`
  );
  // Group by modifier group
  const groups = {};
  for (const row of result.rows) {
    const groupId = row.id;
    if (!groups[groupId]) {
      groups[groupId] = {
        id: groupId,
        name: row.name,
        min_options: row.min_options,
        max_options: row.max_options,
        mandatory: row.mandatory,
        modifiers: [],
      };
    }
    if (row.modifier_id && row.modifier_name) {
      groups[groupId].modifiers.push({
        id: row.modifier_id,
        name: row.modifier_name,
        price_delta: row.price_delta,
        is_size: row.is_size,
        available: row.available,
      });
    }
  }
  res.json({ groups: Object.values(groups) });
}

/**
 * POST /api/menu/modifier-groups - Create new modifier group
 */
async function createModifierGroup(req, res) {
  const { name, min_options, max_options, mandatory } = req.body;

  if (!name) {
    return res.status(400).json({
      error: { code: "validation_error", message: "name is required" },
    });
  }

  const result = await pool.query(
    `INSERT INTO modifier_groups (name, min_options, max_options, mandatory)
     VALUES ($1, $2, $3, $4)
     RETURNING id, name, min_options, max_options, mandatory`,
    [name, min_options || 0, max_options || 0, mandatory || false]
  );

  res.status(201).json({ group: result.rows[0] });
}

/**
 * PATCH /api/menu/modifier-groups/:id - Update modifier group
 */
async function updateModifierGroup(req, res) {
  const { id } = req.params;
  const { name, min_options, max_options, mandatory } = req.body;

  const result = await pool.query(
    `UPDATE modifier_groups SET name = $1, min_options = $2, max_options = $3, mandatory = $4
     WHERE id = $5
     RETURNING id, name, min_options, max_options, mandatory`,
    [name, min_options, max_options, mandatory, id]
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
    "DELETE FROM modifier_groups WHERE id = $1 RETURNING id",
    [id]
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
  const { name, price_delta, is_size, available } = req.body;

  if (!name) {
    return res.status(400).json({
      error: { code: "validation_error", message: "name is required" },
    });
  }

  const result = await pool.query(
    `INSERT INTO modifiers (name, price_delta, is_size, available, modifier_group_id)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, name, price_delta, is_size, available`,
    [name, price_delta || 0, is_size || false, available !== false, groupId]
  );

  res.status(201).json({ modifier: result.rows[0] });
}

/**
 * PATCH /api/menu/modifiers/:id - Update modifier option
 */
async function updateModifierOption(req, res) {
  const { id } = req.params;
  const { name, price_delta, is_size, available } = req.body;

  const result = await pool.query(
    `UPDATE modifiers SET name = $1, price_delta = $2, is_size = $3, available = $4
     WHERE id = $5
     RETURNING id, name, price_delta, is_size, available`,
    [name, price_delta, is_size, available, id]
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
    `SELECT m.id, m.name, m.price_delta, m.is_size, m.available,
            oim.qty as order_item_modifier_qty
       FROM modifiers m
       LEFT JOIN order_item_modifiers oim ON oim.modifier_id = m.id
      WHERE oim.order_item_id IN (
        SELECT id FROM order_items WHERE menu_item_id = $1
      )
      ORDER BY m.id`,
    [itemId]
  );

  res.json({ modifiers: result.rows });
}

/**
 * POST /api/menu/items/:id/combo - Add combo component
 */
async function addComboComponent(req, res) {
  const { id: itemId } = req.params;
  const { modifier_group_id, modifier_id, qty } = req.body;

  const result = await pool.query(
    `INSERT INTO combo_components (menu_item_id, modifier_group_id, modifier_id, qty)
     VALUES ($1, $2, $3, $4)
     RETURNING id, menu_item_id, modifier_group_id, modifier_id, qty`,
    [itemId, modifier_group_id, modifier_id, qty || 1]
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
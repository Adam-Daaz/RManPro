"use strict";

const { pool } = require("../db/pool");

async function listBranches(req, res) {
  // Managers need the inactive branches too (to re-enable them); the till and
  // other staff pages only see branches they can actually sell from.
  const isManagement = req.user && (req.user.role === "admin" || req.user.role === "manager");
  const result = await pool.query(
    `SELECT id, name, is_active, is_default, settings, created_at
       FROM branches
      WHERE restaurant_id = $1${isManagement ? "" : " AND is_active = TRUE"}
      ORDER BY created_at`,
    [req.restaurant_id]
  );
  res.json({ branches: result.rows });
}

async function createBranch(req, res) {
  const { name, settings } = req.body || {};
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: { code: "validation_error", message: "name is required" } });
  }
  const result = await pool.query(
    "INSERT INTO branches (restaurant_id, name, settings) VALUES ($1, $2, $3) RETURNING id, name, is_active, settings, created_at",
    [req.restaurant_id, String(name).trim(), settings && typeof settings === "object" ? settings : {}]
  );
  res.status(201).json({ branch: result.rows[0] });
}

async function updateBranch(req, res) {
  const { id } = req.params;
  const { name, is_active, settings } = req.body || {};
  const result = await pool.query(
    `UPDATE branches
        SET name = COALESCE($1, name),
            is_active = COALESCE($2, is_active),
            settings = COALESCE($3, settings),
            updated_at = now()
      WHERE id = $4 AND restaurant_id = $5
      RETURNING id, name, is_active, settings, created_at`,
    [name ? String(name).trim() : null, typeof is_active === "boolean" ? is_active : null, settings && typeof settings === "object" ? settings : null, id, req.restaurant_id]
  );
  if (result.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "branch not found" } });
  }
  res.json({ branch: result.rows[0] });
}

async function getBranchSettings(req, res) {
  const { id } = req.params;
  const result = await pool.query(
    "SELECT id, settings FROM branches WHERE id = $1 AND restaurant_id = $2",
    [id, req.restaurant_id]
  );
  if (result.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "branch not found" } });
  }
  res.json({ branch_id: result.rows[0].id, settings: result.rows[0].settings || {} });
}

async function updateBranchSettings(req, res) {
  const { id } = req.params;
  const { settings } = req.body || {};
  if (!settings || typeof settings !== "object") {
    return res.status(400).json({ error: { code: "validation_error", message: "settings object is required" } });
  }
  const result = await pool.query(
    `UPDATE branches
        SET settings = settings || $1::jsonb,
            updated_at = now()
      WHERE id = $2 AND restaurant_id = $3
      RETURNING id, settings`,
    [JSON.stringify(settings), id, req.restaurant_id]
  );
  if (result.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "branch not found" } });
  }
  res.json({ branch_id: result.rows[0].id, settings: result.rows[0].settings });
}

module.exports = { listBranches, createBranch, updateBranch, getBranchSettings, updateBranchSettings };
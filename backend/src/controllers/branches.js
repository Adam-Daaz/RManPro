"use strict";

const { pool } = require("../db/pool");

async function listBranches(req, res) {
  // Managers need the inactive branches too (to re-enable them); the till and
  // other staff pages only see branches they can actually sell from.
  const isManagement = req.user && (req.user.role === "admin" || req.user.role === "manager");
  const result = await pool.query(
    `SELECT id, name, is_active, created_at
       FROM branches
      WHERE restaurant_id = $1${isManagement ? "" : " AND is_active = TRUE"}
      ORDER BY created_at`,
    [req.restaurant_id]
  );
  res.json({ branches: result.rows });
}

async function createBranch(req, res) {
  const { name } = req.body || {};
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: { code: "validation_error", message: "name is required" } });
  }
  const result = await pool.query(
    "INSERT INTO branches (restaurant_id, name) VALUES ($1, $2) RETURNING id, name, is_active, created_at",
    [req.restaurant_id, String(name).trim()]
  );
  res.status(201).json({ branch: result.rows[0] });
}

async function updateBranch(req, res) {
  const { id } = req.params;
  const { name, is_active } = req.body || {};
  const result = await pool.query(
    `UPDATE branches
        SET name = COALESCE($1, name),
            is_active = COALESCE($2, is_active),
            updated_at = now()
      WHERE id = $3 AND restaurant_id = $4
      RETURNING id, name, is_active, created_at`,
    [name ? String(name).trim() : null, typeof is_active === "boolean" ? is_active : null, id, req.restaurant_id]
  );
  if (result.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "branch not found" } });
  }
  res.json({ branch: result.rows[0] });
}

module.exports = { listBranches, createBranch, updateBranch };
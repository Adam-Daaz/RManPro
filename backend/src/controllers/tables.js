"use strict";

const { pool } = require("../db/pool");

/**
 * GET /api/tables - List all tables for the restaurant
 */
async function listTables(req, res) {
  const result = await pool.query(
    "SELECT id, capacity, status FROM tables ORDER BY id"
  );
  res.json({ tables: result.rows });
}

/**
 * PATCH /api/tables/:id - Update table status
 */
async function updateTable(req, res) {
  const { id } = req.params;
  const { status } = req.body;

  if (!status || !["free", "occupied", "maintenance"].includes(status)) {
    return res.status(400).json({
      error: { code: "validation_error", message: "status must be one of: free, occupied, maintenance" },
    });
  }

  const result = await pool.query(
    "UPDATE tables SET status = $1, updated_at = now() WHERE id = $2 RETURNING id, capacity, status",
    [status, id]
  );

  if (result.rows.length === 0) {
    return res.status(404).json({
      error: { code: "not_found", message: "table not found" },
    });
  }

  res.json({ table: result.rows[0] });
}

module.exports = { listTables, updateTable };
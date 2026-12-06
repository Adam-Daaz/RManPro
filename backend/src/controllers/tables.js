"use strict";

const { pool } = require("../db/pool");

const ALLOWED_STATUSES = ["free", "occupied", "reserved", "cleaning"];

/**
 * GET /api/tables - List all tables for the restaurant
 */
async function listTables(req, res) {
  const restaurantId = req.restaurant_id;

  const result = await pool.query(
    `SELECT id, table_number, capacity, area, status, is_active
       FROM tables
      WHERE restaurant_id = $1 AND is_active = TRUE
      ORDER BY table_number`,
    [restaurantId]
  );

  res.json({ tables: result.rows });
}

/**
 * PATCH /api/tables/:id - Update table status
 */
async function updateTable(req, res) {
  const { id } = req.params;
  const { status } = req.body;

  if (!status || !ALLOWED_STATUSES.includes(status)) {
    return res.status(400).json({
      error: {
        code: "validation_error",
        message: `status must be one of: ${ALLOWED_STATUSES.join(", ")}`,
      },
    });
  }

  const result = await pool.query(
    `UPDATE tables
        SET status = $1, updated_at = now()
      WHERE id = $2 AND restaurant_id = $3
      RETURNING id, table_number, capacity, area, status`,
    [status, id, req.restaurant_id]
  );

  if (result.rows.length === 0) {
    return res.status(404).json({
      error: { code: "not_found", message: "table not found" },
    });
  }

  res.json({ table: result.rows[0] });
}

module.exports = { listTables, updateTable };
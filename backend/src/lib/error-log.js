"use strict";

// Durable copy of the recent errors. error-tracker keeps the ring buffer for
// fast counts, and writes each entry here so a restart does not erase it.

const { pool } = require("../db/pool");

async function insert(entry) {
  await pool.query(
    `INSERT INTO error_log (restaurant_id, at, method, path, status, message)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      entry.restaurant_id || null,
      entry.at || new Date().toISOString(),
      entry.method || null,
      entry.path || null,
      entry.status || null,
      entry.message || null,
    ]
  );
}

async function list(restaurantId, { limit = 20, includeResolved = false } = {}) {
  const caps = Math.max(1, Math.min(Number(limit) || 20, 100));
  const result = await pool.query(
    `SELECT id, at, method, path, status, message, resolved_at
       FROM error_log
      WHERE restaurant_id = $1
        ${includeResolved ? "" : "AND resolved_at IS NULL"}
      ORDER BY at DESC
      LIMIT $2`,
    [restaurantId, caps]
  );
  return result.rows;
}

async function countUnresolved(restaurantId) {
  const result = await pool.query(
    "SELECT COUNT(*)::int AS c FROM error_log WHERE restaurant_id = $1 AND resolved_at IS NULL",
    [restaurantId]
  );
  return Number((result.rows[0] && result.rows[0].c) || 0);
}

async function resolveAll(restaurantId, staffId) {
  const result = await pool.query(
    `UPDATE error_log
        SET resolved_at = now(), resolved_by = $2
      WHERE restaurant_id = $1 AND resolved_at IS NULL`,
    [restaurantId, staffId || null]
  );
  return result.rowCount;
}

module.exports = { insert, list, countUnresolved, resolveAll };

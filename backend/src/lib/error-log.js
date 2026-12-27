"use strict";

// Durable copy of the recent errors. error-tracker keeps the ring buffer for
// fast counts, and writes each entry here so a restart does not erase it.

const { pool } = require("../db/pool");
const { systemPool } = require("../db/system-pool");
const { getTenantId, runWithTenant } = require("../db/tenant-context");

async function insert(entry) {
  const write = () =>
    pool.query(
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
  // Inside a request the pool already carries the verified tenant. A direct
  // library call (no request) binds the entry's own tenant so the RLS check
  // sees the same value.
  if (getTenantId() || !entry.restaurant_id) return write();
  return runWithTenant(entry.restaurant_id, write);
}

async function list(restaurantId, { limit = 20, includeResolved = false } = {}) {
  const caps = Math.max(1, Math.min(Number(limit) || 20, 100));
  const result = await pool.query(
    `SELECT e.id, e.at, e.method, e.path, e.status, e.message,
            e.resolved_at, e.resolved_by, s.name AS resolved_by_name
       FROM error_log e
       LEFT JOIN staff s ON s.id = e.resolved_by
      WHERE e.restaurant_id = $1
        ${includeResolved ? "" : "AND e.resolved_at IS NULL"}
      ORDER BY e.at DESC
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

// The table must not grow without a limit. Two rules:
//   * a handled error leaves after this many days;
//   * each restaurant keeps at most this many rows (open ones included).
const RESOLVED_RETENTION_DAYS = 14;
const MAX_ROWS_PER_RESTAURANT = 500;

async function prune({
  days = RESOLVED_RETENTION_DAYS,
  maxPerRestaurant = MAX_ROWS_PER_RESTAURANT,
  metricsDays = Number(process.env.METRICS_RETENTION_DAYS) || 30,
} = {}) {
  // Scheduler path: retention is global and crosses tenants.
  const old = await systemPool.query(
    `DELETE FROM error_log
      WHERE resolved_at IS NOT NULL
        AND resolved_at < now() - make_interval(days => $1)`,
    [days]
  );
  // Keep the newest rows per restaurant; drop the rest, resolved or not.
  const trimmed = await systemPool.query(
    `DELETE FROM error_log e
      USING (
        SELECT id FROM (
          SELECT id, row_number() OVER (PARTITION BY restaurant_id ORDER BY at DESC) AS rn
            FROM error_log
        ) ranked
        WHERE rn > $1
      ) extra
      WHERE e.id = extra.id`,
    [maxPerRestaurant]
  );
  // Durable metrics share this sweep so no new systemPool path is added.
  const metrics = await systemPool.query(
    `DELETE FROM tenant_metrics_windows
      WHERE window_start < now() - make_interval(days => $1)`,
    [metricsDays]
  );
  return {
    deleted_resolved: old.rowCount,
    trimmed: trimmed.rowCount,
    metrics_deleted: metrics.rowCount,
  };
}

/**
 * Global read of durable metrics for the platform metrics endpoint. Kept in
 * this module so the only cross-tenant read path stays the existing
 * observability path (no new systemPool path). `since` is always explicit.
 */
async function readTenantMetricsSince(since, bucketColumns) {
  const sums = bucketColumns.map((c) => `COALESCE(SUM(${c}), 0) AS ${c}`).join(",\n         ");
  return systemPool.query(
    `SELECT restaurant_id,
            COALESCE(SUM(requests), 0) AS requests,
            COALESCE(SUM(errors_5xx), 0) AS errors_5xx,
            COALESCE(SUM(rate_limited), 0) AS rate_limited,
            ${sums}
       FROM tenant_metrics_windows
      WHERE window_start >= $1::timestamptz
      GROUP BY restaurant_id`,
    [since instanceof Date ? since.toISOString() : since]
  );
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

module.exports = {
  insert,
  list,
  countUnresolved,
  resolveAll,
  prune,
  readTenantMetricsSince,
  RESOLVED_RETENTION_DAYS,
  MAX_ROWS_PER_RESTAURANT,
};

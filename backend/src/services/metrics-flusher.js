"use strict";

/**
 * Durable metrics: flush memory to `tenant_metrics_windows` and read a window
 * back for /api/internal/metrics.
 *
 * Writes use the normal pool inside runWithTenant(tenantId, ...), so RLS
 * applies to every row. Each flush upserts (adds) into the current one-minute
 * window, so several instances sum correctly. A failed write is logged and
 * swallowed: metrics must never break a request.
 *
 * The read is a global aggregate across tenants for the platform metrics
 * endpoint only; it uses systemPool with an explicit time predicate.
 */

const { pool } = require("../db/pool");
const { systemPool } = require("../db/system-pool");
const { runWithTenant } = require("../db/tenant-context");
const {
  BUCKET_COUNT,
  drainTenantMetrics,
  thresholds,
  buildAlerts,
  statsFromCounts,
} = require("../lib/tenant-metrics");
const { dispatchMetricAlerts } = require("./metrics-alerts");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const MIN_WINDOW_MS = 60 * 1000;
const MAX_WINDOW_MS = 24 * 60 * 60 * 1000;

const BUCKET_COLUMNS = Array.from({ length: BUCKET_COUNT }, (_, i) => `b${i}`);
const UPSERT_METRICS_SQL = `
  INSERT INTO tenant_metrics_windows
    (restaurant_id, window_start, requests, errors_5xx, rate_limited, ${BUCKET_COLUMNS.join(", ")})
  VALUES ($1, $2, $3, $4, $5, ${BUCKET_COLUMNS.map((_, i) => `$${i + 6}`).join(", ")})
  ON CONFLICT (restaurant_id, window_start) DO UPDATE SET
    requests = tenant_metrics_windows.requests + EXCLUDED.requests,
    errors_5xx = tenant_metrics_windows.errors_5xx + EXCLUDED.errors_5xx,
    rate_limited = tenant_metrics_windows.rate_limited + EXCLUDED.rate_limited,
    ${BUCKET_COLUMNS.map((c) => `${c} = tenant_metrics_windows.${c} + EXCLUDED.${c}`).join(",\n    ")},
    updated_at = now()
`;

function windowStartOf(nowMs) {
  return new Date(Math.floor(nowMs / 60000) * 60000);
}

async function flushMetrics({ nowMs = Date.now() } = {}) {
  const entries = drainTenantMetrics();
  const windowStart = windowStartOf(nowMs);
  let flushed = 0;
  for (const entry of entries) {
    if (!UUID_RE.test(entry.tenantId)) continue;
    const params = [
      entry.tenantId,
      windowStart,
      entry.requests,
      entry.errors_5xx,
      entry.rate_limited,
      ...entry.buckets,
    ];
    try {
      await runWithTenant(entry.tenantId, () => pool.query(UPSERT_METRICS_SQL, params));
      flushed += 1;
    } catch (err) {
      console.error(`metrics flush (${entry.tenantId}): ${err.message}`);
    }
  }
  return { flushed, window_start: windowStart.toISOString() };
}

function parseWindow(value) {
  if (!value) return Number(process.env.METRICS_WINDOW_MS) || DEFAULT_WINDOW_MS;
  const match = /^(\d+)\s*([smhd])?$/i.exec(String(value).trim());
  if (!match) return DEFAULT_WINDOW_MS;
  const n = Number(match[1]);
  const unit = (match[2] || "m").toLowerCase();
  const factor = { s: 1000, m: 60000, h: 3600000, d: 86400000 }[unit];
  const ms = n * factor;
  if (!Number.isFinite(ms) || ms <= 0) return DEFAULT_WINDOW_MS;
  return Math.min(MAX_WINDOW_MS, Math.max(MIN_WINDOW_MS, ms));
}

async function readDurableTenants({ since }) {
  const sums = BUCKET_COLUMNS.map((c) => `COALESCE(SUM(${c}), 0) AS ${c}`).join(",\n         ");
  const result = await systemPool.query(
    `SELECT restaurant_id,
            COALESCE(SUM(requests), 0) AS requests,
            COALESCE(SUM(errors_5xx), 0) AS errors_5xx,
            COALESCE(SUM(rate_limited), 0) AS rate_limited,
            ${sums}
       FROM tenant_metrics_windows
      WHERE window_start >= $1::timestamptz
      GROUP BY restaurant_id`,
    [since.toISOString()]
  );
  const out = {};
  for (const row of result.rows) {
    const buckets = BUCKET_COLUMNS.map((c) => Number(row[c]) || 0);
    out[row.restaurant_id] = statsFromCounts({
      requests: row.requests,
      errors_5xx: row.errors_5xx,
      rate_limited: row.rate_limited,
      buckets,
    });
  }
  return out;
}

async function durableSnapshot({ window, nowMs = Date.now() } = {}) {
  const windowMs = parseWindow(window);
  const since = new Date(nowMs - windowMs);
  await flushMetrics({ nowMs });
  const limits = thresholds();
  const tenants = await readDurableTenants({ since });
  const alerts = buildAlerts(tenants, limits);
  try {
    await dispatchMetricAlerts(alerts);
  } catch (err) {
    console.error(`metrics alerts: ${err.message}`);
  }
  return {
    generated_at: new Date(nowMs).toISOString(),
    since: since.toISOString(),
    window_ms: windowMs,
    thresholds: limits,
    tenants,
    alerts,
  };
}

module.exports = {
  flushMetrics,
  durableSnapshot,
  readDurableTenants,
  parseWindow,
  windowStartOf,
  DEFAULT_WINDOW_MS,
};

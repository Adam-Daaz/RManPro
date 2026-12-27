"use strict";

/**
 * Per-tenant request metrics, histogram buckets and alert thresholds.
 *
 * Memory holds the counters since the process started. A periodic flusher
 * drains them into `tenant_metrics_windows` (one row per tenant per minute),
 * so the numbers survive a restart and add up across server instances. The
 * duration is kept as a fixed histogram instead of raw samples.
 */

// 11 finite bounds in ms plus one overflow bucket (> 10s).
const BUCKET_BOUNDS = [5, 10, 25, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
const BUCKET_UPPERS = [...BUCKET_BOUNDS, 20000];
const BUCKET_COUNT = BUCKET_UPPERS.length;
const DEFAULT_MIN_REQUESTS = 20;

const tenants = new Map();
const startedAt = Date.now();

function bucketIndex(ms) {
  for (let i = 0; i < BUCKET_BOUNDS.length; i += 1) {
    if (ms <= BUCKET_BOUNDS[i]) return i;
  }
  return BUCKET_COUNT - 1;
}

function entryFor(tenantId) {
  let entry = tenants.get(tenantId);
  if (!entry) {
    entry = {
      requests: 0,
      errors_5xx: 0,
      rate_limited: 0,
      buckets: new Array(BUCKET_COUNT).fill(0),
    };
    tenants.set(tenantId, entry);
  }
  return entry;
}

function recordTenantMetric({ tenantId, statusCode, durationMs }) {
  const entry = entryFor(tenantId || "unknown");
  entry.requests += 1;
  if (statusCode >= 500) entry.errors_5xx += 1;
  if (statusCode === 429) entry.rate_limited += 1;
  const ms = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
  entry.buckets[bucketIndex(ms)] += 1;
}

function p95OfBuckets(buckets) {
  const counts = Array.from(buckets || [], (n) => Number(n) || 0);
  const total = counts.reduce((a, b) => a + b, 0);
  if (total === 0) return 0;
  const target = Math.ceil(total * 0.95);
  let seen = 0;
  for (let i = 0; i < BUCKET_UPPERS.length; i += 1) {
    seen += counts[i] || 0;
    if (seen >= target) return Math.round(BUCKET_UPPERS[i] * 10) / 10;
  }
  return BUCKET_UPPERS[BUCKET_UPPERS.length - 1];
}

function numberEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function thresholds() {
  return {
    min_requests: numberEnv("METRICS_MIN_REQUESTS", DEFAULT_MIN_REQUESTS),
    error_rate_5xx: numberEnv("METRICS_5XX_RATE_THRESHOLD", 0.05),
    p95_ms: numberEnv("METRICS_P95_MS_THRESHOLD", 1500),
    rate_limited: numberEnv("METRICS_429_THRESHOLD", 50),
  };
}

function buildAlerts(byTenant, limits) {
  const alerts = [];
  for (const [tenantId, stats] of Object.entries(byTenant)) {
    if (stats.requests >= limits.min_requests && stats.error_rate_5xx > limits.error_rate_5xx) {
      alerts.push({
        tenant_id: tenantId,
        kind: "high_5xx_rate",
        value: stats.error_rate_5xx,
        threshold: limits.error_rate_5xx,
      });
    }
    if (stats.requests >= limits.min_requests && stats.p95_ms > limits.p95_ms) {
      alerts.push({
        tenant_id: tenantId,
        kind: "high_p95_ms",
        value: stats.p95_ms,
        threshold: limits.p95_ms,
      });
    }
    if (stats.rate_limited > limits.rate_limited) {
      alerts.push({
        tenant_id: tenantId,
        kind: "frequent_429",
        value: stats.rate_limited,
        threshold: limits.rate_limited,
      });
    }
  }
  return alerts;
}

function statsFromCounts({ requests, errors_5xx, rate_limited, buckets }) {
  const total = Number(requests) || 0;
  const errors = Number(errors_5xx) || 0;
  const errorRate = total ? Math.round((errors / total) * 10000) / 10000 : 0;
  return {
    requests: total,
    errors_5xx: errors,
    rate_limited: Number(rate_limited) || 0,
    error_rate_5xx: errorRate,
    p95_ms: p95OfBuckets(buckets),
  };
}

function snapshot(nowMs = Date.now()) {
  const limits = thresholds();
  const out = {};
  for (const [tenantId, entry] of tenants.entries()) {
    out[tenantId] = statsFromCounts(entry);
  }
  return {
    generated_at: new Date(nowMs).toISOString(),
    since: new Date(startedAt).toISOString(),
    thresholds: limits,
    tenants: out,
    alerts: buildAlerts(out, limits),
  };
}

/** Return the counters collected so far and clear them (used by the flusher). */
function drainTenantMetrics() {
  const entries = [];
  for (const [tenantId, entry] of tenants.entries()) {
    entries.push({
      tenantId,
      requests: entry.requests,
      errors_5xx: entry.errors_5xx,
      rate_limited: entry.rate_limited,
      buckets: [...entry.buckets],
    });
  }
  tenants.clear();
  return entries;
}

function resetTenantMetrics() {
  tenants.clear();
}

module.exports = {
  BUCKET_BOUNDS,
  BUCKET_UPPERS,
  BUCKET_COUNT,
  bucketIndex,
  recordTenantMetric,
  snapshot,
  drainTenantMetrics,
  resetTenantMetrics,
  thresholds,
  buildAlerts,
  statsFromCounts,
  p95OfBuckets,
};

"use strict";

/**
 * In-memory per-tenant request metrics and alert thresholds.
 *
 * Kept deliberately small: one counter object per tenant and a bounded ring
 * of request durations so p95 stays approximate without large allocations.
 * Metrics live in one process (a restart resets them); logs still carry
 * tenant_id for durable history.
 */

const MAX_SAMPLES = 1000;
const DEFAULT_MIN_REQUESTS = 20;

const tenants = new Map();
const startedAt = Date.now();

function entryFor(tenantId) {
  let entry = tenants.get(tenantId);
  if (!entry) {
    entry = {
      requests: 0,
      errors_5xx: 0,
      rate_limited: 0,
      durations: new Float64Array(MAX_SAMPLES),
      durationCount: 0,
      durationNext: 0,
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
  entry.durations[entry.durationNext] = ms;
  entry.durationNext = (entry.durationNext + 1) % MAX_SAMPLES;
  if (entry.durationCount < MAX_SAMPLES) entry.durationCount += 1;
}

function p95Of(entry) {
  if (entry.durationCount === 0) return 0;
  const samples = Array.from(entry.durations.slice(0, entry.durationCount)).sort((a, b) => a - b);
  const index = Math.min(samples.length - 1, Math.ceil(samples.length * 0.95) - 1);
  return Math.round(samples[index] * 10) / 10;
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

function snapshot(nowMs = Date.now()) {
  const limits = thresholds();
  const out = {};
  const alerts = [];
  for (const [tenantId, entry] of tenants.entries()) {
    const errorRate = entry.requests ? Math.round((entry.errors_5xx / entry.requests) * 10000) / 10000 : 0;
    const p95 = p95Of(entry);
    out[tenantId] = {
      requests: entry.requests,
      errors_5xx: entry.errors_5xx,
      rate_limited: entry.rate_limited,
      error_rate_5xx: errorRate,
      p95_ms: p95,
    };
    if (entry.requests >= limits.min_requests && errorRate > limits.error_rate_5xx) {
      alerts.push({
        tenant_id: tenantId,
        kind: "high_5xx_rate",
        value: errorRate,
        threshold: limits.error_rate_5xx,
      });
    }
    if (entry.requests >= limits.min_requests && p95 > limits.p95_ms) {
      alerts.push({
        tenant_id: tenantId,
        kind: "high_p95_ms",
        value: p95,
        threshold: limits.p95_ms,
      });
    }
    if (entry.rate_limited > limits.rate_limited) {
      alerts.push({
        tenant_id: tenantId,
        kind: "frequent_429",
        value: entry.rate_limited,
        threshold: limits.rate_limited,
      });
    }
  }
  return {
    generated_at: new Date(nowMs).toISOString(),
    since: new Date(startedAt).toISOString(),
    thresholds: limits,
    tenants: out,
    alerts,
  };
}

function resetTenantMetrics() {
  tenants.clear();
}

module.exports = { recordTenantMetric, snapshot, resetTenantMetrics };

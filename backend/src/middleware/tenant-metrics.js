"use strict";

const { recordTenantMetric } = require("../lib/tenant-metrics");

/**
 * Records one metric sample per finished request.
 *
 * The tenant comes from the verified token only (auth middleware or the tenant
 * rate limiter set it). Requests that skip both are counted under "unknown"
 * so they cannot be charged to a real tenant.
 */
function tenantMetrics(req, res, next) {
  if (req.path === "/api/internal/metrics") return next();
  const startedAt = process.hrtime.bigint();
  res.on("finish", () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    const tenantId = req.restaurant_id || req.metricsTenantId || "unknown";
    recordTenantMetric({ tenantId, statusCode: res.statusCode, durationMs });
  });
  return next();
}

module.exports = tenantMetrics;

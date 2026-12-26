"use strict";

const jwt = require("jsonwebtoken");
const { jwtSecret } = require("../config");
const { pool } = require("../db/pool");
const { runWithTenant } = require("../db/tenant-context");

/**
 * Per-tenant rate limit.
 *
 * Counters live in tenant_rate_buckets, so a restart or a second app process
 * keeps counting. Each tenant can override the default ceiling in
 * tenant_quotas. The tenant comes from the verified token only.
 *
 * If the database is unreachable the request is let through (fail open) and
 * the error is logged: the rate limit is noise protection, not auth. Auth and
 * tenant isolation still run after this middleware.
 */
const WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_LIMIT = 1000;

function defaultLimit() {
  const limit = Number(process.env.TENANT_RATE_LIMIT_MAX);
  return Number.isFinite(limit) && limit > 0 ? limit : DEFAULT_LIMIT;
}

function windowStartFor(nowMs, windowMs = WINDOW_MS) {
  return new Date(Math.floor(nowMs / windowMs) * windowMs);
}

async function quotaFor(restaurantId) {
  const { rows } = await pool.query(
    "SELECT requests_per_window FROM tenant_quotas WHERE restaurant_id = $1",
    [restaurantId]
  );
  return rows.length ? rows[0].requests_per_window : defaultLimit();
}

async function incrementBucket(restaurantId, nowMs) {
  const windowStart = windowStartFor(nowMs);
  const { rows } = await pool.query(
    `INSERT INTO tenant_rate_buckets (restaurant_id, window_start, count, window_ms)
     VALUES ($1, $2, 1, $3)
     ON CONFLICT (restaurant_id, window_start)
     DO UPDATE SET count = tenant_rate_buckets.count + 1
     RETURNING count, window_start, window_ms`,
    [restaurantId, windowStart, WINDOW_MS]
  );
  const bucket = rows[0];
  if (bucket.count === 1) {
    // First request of a new window: drop this tenant's older windows.
    await pool
      .query(
        "DELETE FROM tenant_rate_buckets WHERE restaurant_id = $1 AND window_start < $2",
        [restaurantId, bucket.window_start]
      )
      .catch(() => {});
  }
  return bucket;
}

async function tenantRateLimit(req, res, next) {
  const header = req.headers && req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) return next();

  let restaurantId;
  try {
    const payload = jwt.verify(header.slice(7), jwtSecret);
    restaurantId = payload && payload.restaurant_id;
  } catch (err) {
    return next();
  }
  if (!restaurantId) return next();
  // Lets the metrics middleware label this request even if the limiter answers 429.
  req.metricsTenantId = restaurantId;

  const nowMs = Date.now();
  let limit;
  let bucket;
  try {
    ({ limit, bucket } = await runWithTenant(restaurantId, async () => ({
      limit: await quotaFor(restaurantId),
      bucket: await incrementBucket(restaurantId, nowMs),
    })));
  } catch (err) {
    if (req.log) req.log.warn({ err, tenant_id: restaurantId }, "tenant rate limit failed open");
    return next();
  }

  if (bucket.count > limit) {
    const resetAt = new Date(bucket.window_start).getTime() + (bucket.window_ms || WINDOW_MS);
    res.setHeader("Retry-After", Math.max(1, Math.ceil((resetAt - nowMs) / 1000)));
    return res.status(429).json({ error: { code: "rate_limited", message: "tenant rate limit exceeded" } });
  }
  return next();
}

module.exports = tenantRateLimit;
module.exports.WINDOW_MS = WINDOW_MS;
module.exports.windowStartFor = windowStartFor;

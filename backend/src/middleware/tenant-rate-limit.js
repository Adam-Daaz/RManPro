"use strict";

const jwt = require("jsonwebtoken");
const { jwtSecret } = require("../config");

const WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_LIMIT = 1000;
const buckets = new Map();

function tenantRateLimit(req, res, next) {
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

  const now = Date.now();
  let bucket = buckets.get(restaurantId);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + WINDOW_MS };
    buckets.set(restaurantId, bucket);
  }
  bucket.count += 1;

  const limit = Number(process.env.TENANT_RATE_LIMIT_MAX);
  const max = Number.isFinite(limit) && limit > 0 ? limit : DEFAULT_LIMIT;
  if (bucket.count > max) {
    res.setHeader("Retry-After", Math.ceil((bucket.resetAt - now) / 1000));
    return res.status(429).json({ error: { code: "rate_limited", message: "tenant rate limit exceeded" } });
  }
  return next();
}

module.exports = tenantRateLimit;

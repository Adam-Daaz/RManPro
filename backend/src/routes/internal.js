"use strict";

const crypto = require("node:crypto");
const express = require("express");
const { authenticatePlatformOperator } = require("../middleware/platform-auth");
const { durableSnapshot } = require("../services/metrics-flusher");

const router = express.Router();

function secretMatches(header) {
  const secret = process.env.METRICS_SECRET;
  if (!secret) return false;
  if (typeof header !== "string" || header.length === 0) return false;
  const given = Buffer.from(header);
  const expected = Buffer.from(secret);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/**
 * Scraping guard: the shared METRICS_SECRET header, or a platform operator
 * token. A restaurant staff token gets 403 from the platform guard.
 */
async function authenticateMetrics(req, res, next) {
  if (secretMatches(req.headers["x-metrics-secret"])) return next();
  return authenticatePlatformOperator(req, res, next);
}

router.get("/metrics", authenticateMetrics, async (req, res, next) => {
  try {
    res.json(await durableSnapshot({ window: req.query.window }));
  } catch (err) {
    next(err);
  }
});

module.exports = router;

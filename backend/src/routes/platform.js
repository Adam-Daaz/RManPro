"use strict";

const express = require("express");
const rateLimit = require("express-rate-limit");
const {
  login,
  enrollMfa,
  verifyMfa,
  impersonate,
  getTenantQuota,
  setTenantQuota,
  getTenantSubscription,
  setTenantSubscription,
} = require("../controllers/platform");
const {
  authenticatePlatformOperator,
  authenticatePlatformSetup,
} = require("../middleware/platform-auth");

const router = express.Router();

// Same ceiling as the staff login limiter (LOGIN_RATE_LIMIT_MAX lets tests
// sign in every role; production keeps 30 per host per window).
const loginLimit = Number(process.env.LOGIN_RATE_LIMIT_MAX);

const platformLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number.isFinite(loginLimit) && loginLimit > 0 ? loginLimit : 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: { code: "rate_limited", message: "too many login attempts" } },
});

router.post("/login", platformLoginLimiter, async (req, res) => {
  await login(req, res);
});

router.post("/mfa/enroll", authenticatePlatformSetup, async (req, res) => {
  await enrollMfa(req, res);
});

router.post("/mfa/verify", authenticatePlatformSetup, async (req, res) => {
  await verifyMfa(req, res);
});

router.post("/impersonate", authenticatePlatformOperator, async (req, res) => {
  await impersonate(req, res);
});

router.get("/tenants/:id/quota", authenticatePlatformOperator, async (req, res) => {
  await getTenantQuota(req, res);
});

router.put("/tenants/:id/quota", authenticatePlatformOperator, async (req, res) => {
  await setTenantQuota(req, res);
});

// Manual subscription tracking: no payment gateway, the operator sets the state.
router.get("/tenants/:id/subscription", authenticatePlatformOperator, async (req, res) => {
  await getTenantSubscription(req, res);
});

router.put("/tenants/:id/subscription", authenticatePlatformOperator, async (req, res) => {
  await setTenantSubscription(req, res);
});

module.exports = router;

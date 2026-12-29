"use strict";

const express = require("express");
const rateLimit = require("express-rate-limit");
const {
  provisionTenant,
  archiveTenant,
  restoreTenant,
  exportTenant,
  selfServeSignup,
  verifyEmailToken,
  resendVerificationEmail,
} = require("../controllers/tenants");
const { authenticatePlatformOperator } = require("../middleware/platform-auth");

// Public endpoints that create tenants and send mail. Each has a per-IP limit
// and a per-phone limit. Env overrides exist for the test suite; a bad value
// keeps the default and never removes the limit.
function envLimit(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function phoneKey(prefix, field) {
  return (req) => {
    const phone = String((req.body && req.body[field]) || "").trim();
    return `${prefix}:${phone || "none"}`;
  };
}

function limiter(limit, message) {
  return rateLimit({
    windowMs: 60 * 60 * 1000,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: { code: "rate_limited", message } },
  });
}

const signupIpLimiter = limiter(envLimit("SIGNUP_IP_RATE_LIMIT_MAX", 10), "too many signup requests");
const signupPhoneLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: envLimit("SIGNUP_PHONE_RATE_LIMIT_MAX", 5),
  keyGenerator: phoneKey("signup-phone", "adminPhone"),
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: { code: "rate_limited", message: "too many signup requests for this phone" } },
});
const resendIpLimiter = limiter(
  envLimit("RESEND_IP_RATE_LIMIT_MAX", 10),
  "too many resend requests"
);
const resendPhoneLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: envLimit("RESEND_PHONE_RATE_LIMIT_MAX", 3),
  keyGenerator: phoneKey("resend-phone", "phone"),
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: { code: "rate_limited", message: "too many resend requests for this phone" } },
});

const router = express.Router();
router.post("/signup", signupIpLimiter, signupPhoneLimiter, selfServeSignup);
router.post("/verify-email", verifyEmailToken);
router.post("/resend-verification", resendIpLimiter, resendPhoneLimiter, resendVerificationEmail);
router.post("/", authenticatePlatformOperator, provisionTenant);
router.post("/:id/archive", authenticatePlatformOperator, archiveTenant);
router.post("/:id/restore", authenticatePlatformOperator, restoreTenant);
// Platform operator only: tenant data export for support and portability.
router.get("/:id/export", authenticatePlatformOperator, async (req, res) => {
  await exportTenant(req, res);
});
module.exports = router;

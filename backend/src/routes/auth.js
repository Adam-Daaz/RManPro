"use strict";

const express = require("express");
const rateLimit = require("express-rate-limit");
const {
  login,
  refresh,
  logout,
  me,
  updateTheme,
  updateEmail,
  sendMyEmailVerification,
} = require("../controllers/auth");
const mfaCtrl = require("../controllers/mfa");
const { validate } = require("../middleware/validate");
const { authenticateToken } = require("../middleware/auth");

// Input schemas (Zod)
const loginSchema = require("../schemas/auth-login").loginSchema;

const router = express.Router();

// A second, narrower limiter on top of the global /api limiter. The per-staff
// lockout in the controller stops guessing one account; this stops spraying
// many phones from one host.
// Env override lets the test suite sign in every seeded role; production keeps
// 30 logins per host per window, and a bad value must not remove the limit.
const loginLimit = Number(process.env.LOGIN_RATE_LIMIT_MAX);

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number.isFinite(loginLimit) && loginLimit > 0 ? loginLimit : 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: { code: "rate_limited", message: "too many login attempts" } },
});

// ── POST /api/auth/login ─────────────────────────────────────────────────────
router.post(
  "/login",
  loginLimiter,
  validate(loginSchema, "body"),
  async (req, res) => {
    await login(req, res);
  }
);

// ── GET /api/auth/me ─────────────────────────────────────────────────────────
router.get("/me", authenticateToken, async (req, res) => {
  await me(req, res);
});

// ── PATCH /api/auth/theme ────────────────────────────────────────────────────
router.patch("/theme", authenticateToken, async (req, res) => {
  await updateTheme(req, res);
});

// ── PATCH /api/auth/email ────────────────────────────────────────────────────
router.patch("/email", authenticateToken, async (req, res) => {
  await updateEmail(req, res);
});

// ── POST /api/auth/verify-email/send ─────────────────────────────────────────
router.post("/verify-email/send", authenticateToken, async (req, res) => {
  await sendMyEmailVerification(req, res);
});

// ── POST /api/auth/refresh ───────────────────────────────────────────────────
router.post("/refresh", async (req, res) => {
  await refresh(req, res);
});

// ── POST /api/auth/logout ────────────────────────────────────────────────────
router.post("/logout", authenticateToken, async (req, res) => {
  await logout(req, res);
});

// ── MFA ─────────────────────────────────────────────────────────────────────
router.post("/mfa/enroll", authenticateToken, async (req, res) => { await mfaCtrl.enroll(req, res); });
router.post("/mfa/verify", authenticateToken, async (req, res) => { await mfaCtrl.verifyEnrollment(req, res); });
router.post("/mfa/disable", authenticateToken, async (req, res) => { await mfaCtrl.disable(req, res); });

// ── Devices ─────────────────────────────────────────────────────────────────
router.get("/devices", authenticateToken, async (req, res) => { await mfaCtrl.listDevices(req, res); });
router.delete("/devices/:id", authenticateToken, async (req, res) => { await mfaCtrl.revokeDevice(req, res); });

module.exports = router;
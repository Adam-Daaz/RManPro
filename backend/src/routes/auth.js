"use strict";

const express = require("express");
const { login, refresh, logout, me } = require("../controllers/auth");
const { validate } = require("../middleware/validate");
const { authenticateToken } = require("../middleware/auth");

// Input schemas (Zod)
const loginSchema = require("../schemas/auth-login").loginSchema;

const router = express.Router();

// ── POST /api/auth/login ─────────────────────────────────────────────────────
router.post(
  "/login",
  validate(loginSchema, "body"),
  async (req, res) => {
    await login(req, res);
  }
);

// ── GET /api/auth/me ─────────────────────────────────────────────────────────
router.get("/me", authenticateToken, async (req, res) => {
  await me(req, res);
});

// ── POST /api/auth/refresh ───────────────────────────────────────────────────
router.post("/refresh", async (req, res) => {
  await refresh(req, res);
});

// ── POST /api/auth/logout ────────────────────────────────────────────────────
router.post("/logout", authenticateToken, async (req, res) => {
  await logout(req, res);
});

module.exports = router;
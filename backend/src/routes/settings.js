"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const { getSmtpSettings, updateSmtpSettings } = require("../controllers/settings");

const router = express.Router();
const adminOnly = authorizeRoles("admin");

router.get("/smtp", authenticateToken, adminOnly, async (req, res) => {
  await getSmtpSettings(req, res);
});
router.patch("/smtp", authenticateToken, adminOnly, async (req, res) => {
  await updateSmtpSettings(req, res);
});

module.exports = router;
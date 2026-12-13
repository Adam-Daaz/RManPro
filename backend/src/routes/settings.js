"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  getSmtpSettings,
  updateSmtpSettings,
  getAlertSettings,
  updateAlertSettings,
  sendTestAlertEmail,
} = require("../controllers/settings");

const router = express.Router();
const adminOnly = authorizeRoles("admin");

router.get("/smtp", authenticateToken, adminOnly, getSmtpSettings);
router.patch("/smtp", authenticateToken, adminOnly, updateSmtpSettings);

// The owner alert address is a management setting, not a server secret.
router.get("/alerts", authenticateToken, authorizeRoles("admin", "manager"), getAlertSettings);
router.patch(
  "/alerts",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  updateAlertSettings
);
router.post(
  "/alerts/test",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  sendTestAlertEmail
);

module.exports = router;

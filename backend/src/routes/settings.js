"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  getSmtpSettings,
  updateSmtpSettings,
  getAlertSettings,
  updateAlertSettings,
  sendTestAlertEmail,
  runAlertsNow,
  getCurrencySettings,
  updateCurrencySettings,
  getShiftSettings,
  updateShiftSettings,
  getSubscriptionSettings,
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
  "/alerts/run",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  runAlertsNow
);
router.post(
  "/alerts/test",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  sendTestAlertEmail
);

router.get(
  "/currency",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  getCurrencySettings
);
router.patch(
  "/currency",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  updateCurrencySettings
);

// Shift settings: the blind count hides the expected cash from the cashier.
router.get(
  "/shifts",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  getShiftSettings
);
router.patch(
  "/shifts",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  updateShiftSettings
);

router.get(
  "/subscription",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  getSubscriptionSettings
);

module.exports = router;

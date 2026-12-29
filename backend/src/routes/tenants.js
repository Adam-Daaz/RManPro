"use strict";

const express = require("express");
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

const router = express.Router();
router.post("/signup", selfServeSignup);
router.post("/verify-email", verifyEmailToken);
router.post("/resend-verification", resendVerificationEmail);
router.post("/", authenticatePlatformOperator, provisionTenant);
router.post("/:id/archive", authenticatePlatformOperator, archiveTenant);
router.post("/:id/restore", authenticatePlatformOperator, restoreTenant);
// Platform operator only: tenant data export for support and portability.
router.get("/:id/export", authenticatePlatformOperator, async (req, res) => {
  await exportTenant(req, res);
});
module.exports = router;

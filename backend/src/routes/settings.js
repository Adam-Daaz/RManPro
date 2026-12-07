"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const { getSmtpSettings, updateSmtpSettings } = require("../controllers/settings");

const router = express.Router();
const adminOnly = authorizeRoles("admin");

router.get("/smtp", authenticateToken, adminOnly, getSmtpSettings);
router.patch("/smtp", authenticateToken, adminOnly, updateSmtpSettings);

module.exports = router;
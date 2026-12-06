"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const { listAudit } = require("../controllers/audit");

const router = express.Router();

// GET /api/audit - sensitive actions, newest first
router.get("/", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await listAudit(req, res);
});

module.exports = router;

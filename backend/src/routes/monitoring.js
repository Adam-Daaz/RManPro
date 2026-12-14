"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const { overview, listErrors, resolveErrors } = require("../controllers/monitoring");

const router = express.Router();

router.get(
  "/overview",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  async (req, res) => {
    await overview(req, res);
  }
);

router.get(
  "/errors",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  async (req, res) => {
    await listErrors(req, res);
  }
);

router.post(
  "/errors/resolve",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  async (req, res) => {
    await resolveErrors(req, res);
  }
);

module.exports = router;
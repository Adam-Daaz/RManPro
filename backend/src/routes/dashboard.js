"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const { overview, recentOrders } = require("../controllers/dashboard");

const router = express.Router();

// GET /api/dashboard/overview - overview metrics
router.get("/overview", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await overview(req, res);
});

// GET /api/dashboard/recent-orders - recent orders
router.get("/recent-orders", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await recentOrders(req, res);
});

module.exports = router;
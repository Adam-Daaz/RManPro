"use strict";

const express = require("express");
const { authenticateToken } = require("../middleware/auth");
const { listInventory, listLowStockAlerts } = require("../controllers/inventory");

const router = express.Router();

// GET /api/inventory - list all inventory items with stock levels
router.get("/", authenticateToken, async (req, res) => {
  await listInventory(req, res);
});


// GET /api/inventory/alerts - low stock alerts
router.get("/alerts", authenticateToken, async (req, res) => {
  await listLowStockAlerts(req, res);
});

module.exports = router;
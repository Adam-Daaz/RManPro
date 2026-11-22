"use strict";

const express = require("express");
const { authenticateToken } = require("../middleware/auth");
const { listInventory, deductInventory, listLowStockAlerts } = require("../controllers/inventory");

const router = express.Router();

// GET /api/inventory - list all inventory items with stock levels
router.get("/", authenticateToken, async (req, res) => {
  await listInventory(req, res);
});

// POST /api/inventory/deduct - deduct inventory (internal call from order flow)
router.post("/deduct", authenticateToken, async (req, res) => {
  await deductInventory(req, res);
});

// GET /api/inventory/alerts - low stock alerts
router.get("/alerts", authenticateToken, async (req, res) => {
  await listLowStockAlerts(req, res);
});

module.exports = router;
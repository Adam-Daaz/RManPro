"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const { syncCatalog, syncOrders } = require("../controllers/sync");

const router = express.Router();
const staff = authorizeRoles("admin", "manager", "cashier");

// GET /api/sync/catalog?since= - whole catalog, or the delta since that moment
router.get("/catalog", authenticateToken, async (req, res) => {
  await syncCatalog(req, res);
});

// POST /api/sync/orders - flush a batch of offline checkouts
router.post("/orders", authenticateToken, staff, async (req, res) => {
  await syncOrders(req, res);
});

module.exports = router;

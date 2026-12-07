"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  listInventory,
  listLowStockAlerts,
  listInventoryTransactions,
  recordInventoryTransaction,
  listInventoryUsage,
  createInventoryUsage,
  deleteInventoryUsage,
  listExpiringItems,
  listReorderItems,
  listPurchaseOrders,
  createPurchaseOrder,
  getPurchaseOrder,
  receivePurchaseOrder,
} = require("../controllers/inventory");

const router = express.Router();

// GET /api/inventory - list all inventory items with stock levels
router.get("/", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await listInventory(req, res);
});

// GET /api/inventory/alerts - low stock alerts
router.get("/alerts", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await listLowStockAlerts(req, res);
});

// GET /api/inventory/transactions - auditable stock movement log
router.get("/transactions", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await listInventoryTransactions(req, res);
});

// POST /api/inventory/transactions - record a manual stock movement
router.post("/transactions", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await recordInventoryTransaction(req, res);
});

// GET /api/inventory/usage - list usage mappings
router.get("/usage", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await listInventoryUsage(req, res);
});

// POST /api/inventory/usage - create a usage mapping
router.post("/usage", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await createInventoryUsage(req, res);
});

// DELETE /api/inventory/usage/:id - remove a usage mapping
router.delete("/usage/:id", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await deleteInventoryUsage(req, res);
});

// GET /api/inventory/expiring - items expiring within ?days
router.get("/expiring", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await listExpiringItems(req, res);
});

// GET /api/inventory/reorder - items at or below reorder point
router.get("/reorder", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await listReorderItems(req, res);
});

// Purchase orders
router.get("/purchase-orders", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await listPurchaseOrders(req, res);
});
router.post("/purchase-orders", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await createPurchaseOrder(req, res);
});
router.get("/purchase-orders/:id", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await getPurchaseOrder(req, res);
});
router.post("/purchase-orders/:id/receive", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await receivePurchaseOrder(req, res);
});

module.exports = router;

"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  listInventory,
  createInventoryItem,
  updateInventoryItem,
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
  listInventoryTransfers,
  supplierPerformance,
  getInventoryTransfer,
  createInventoryTransfer,
  receiveInventoryTransfer,
  cancelInventoryTransfer,
  runReorderCheck,
  inventoryForecast,
} = require("../controllers/inventory");

const router = express.Router();

// GET /api/inventory - list all inventory items with stock levels
router.get("/", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await listInventory(req, res);
});

// POST /api/inventory - create an inventory item (optional branch_id)
router.post("/", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await createInventoryItem(req, res);
});

// PATCH /api/inventory/:id - update an inventory item (unit_cost)
router.patch("/:id", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await updateInventoryItem(req, res);
});

// Inventory transfers (plural + singular aliases)
for (const base of ["/transfers", "/transfer", "/inventory-transfers"]) {
  router.get(base, authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
    await listInventoryTransfers(req, res);
  });
  router.post(base, authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
    await createInventoryTransfer(req, res);
  });
  router.get(`${base}/:id`, authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
    await getInventoryTransfer(req, res);
  });
  router.post(`${base}/:id/receive`, authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
    await receiveInventoryTransfer(req, res);
  });
  router.post(`${base}/:id/complete`, authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
    await receiveInventoryTransfer(req, res);
  });
  router.post(`${base}/:id/cancel`, authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
    await cancelInventoryTransfer(req, res);
  });
  router.delete(`${base}/:id`, authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
    await cancelInventoryTransfer(req, res);
  });
}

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

router.post("/reorder/run", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await runReorderCheck(req, res);
});

router.get("/forecast", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await inventoryForecast(req, res);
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

// GET /api/inventory/supplier-performance
router.get("/supplier-performance", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await supplierPerformance(req, res);
});

module.exports = router;

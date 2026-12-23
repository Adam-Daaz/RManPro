"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  listInventory,
  listStock,
  updateStockSettings,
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
  listInventoryCounts,
  createInventoryCount,
  getInventoryCount,
  updateInventoryCount,
  postInventoryCount,
  cancelInventoryCount,
  runReorderCheck,
  inventoryForecast,
  inventorySuggestions,
  createSuggestionsOrder,
  listLots,
  expireLots,
  materialsKpi,
  deleteInventoryItem,
  wasteReport,
  listInventoryCategories,
  createInventoryCategory,
  deleteInventoryCategory,
  importMaterials,
  importMaterialsTemplate,
} = require("../controllers/inventory");

const {
  listSuppliers,
  createSupplier,
  updateSupplier,
  listSupplierPrices,
} = require("../controllers/suppliers");

const router = express.Router();
const guard = [authenticateToken, authorizeRoles("admin", "manager")];

// Suppliers and their prices (Atlas 8). The list is the manager's short book.
router.get("/suppliers", ...guard, async (req, res) => {
  await listSuppliers(req, res);
});
router.post("/suppliers", ...guard, async (req, res) => {
  await createSupplier(req, res);
});
router.patch("/suppliers/:id", ...guard, async (req, res) => {
  await updateSupplier(req, res);
});
router.get("/supplier-prices", ...guard, async (req, res) => {
  await listSupplierPrices(req, res);
});

// GET /api/inventory - list all inventory items with stock levels
router.get("/", ...guard, async (req, res) => {
  await listInventory(req, res);
});

// POST /api/inventory - create a shared inventory item (optional opening stock)
router.post("/", ...guard, async (req, res) => {
  await createInventoryItem(req, res);
});

// Per-branch stock rows and minimum level
router.get("/stock", ...guard, async (req, res) => {
  await listStock(req, res);
});
router.patch("/stock", ...guard, async (req, res) => {
  await updateStockSettings(req, res);
});
router.put("/stock", ...guard, async (req, res) => {
  await updateStockSettings(req, res);
});

// Inventory transfers (plural + singular aliases)
for (const base of ["/transfers", "/transfer", "/inventory-transfers"]) {
  router.get(base, ...guard, async (req, res) => {
    await listInventoryTransfers(req, res);
  });
  router.post(base, ...guard, async (req, res) => {
    await createInventoryTransfer(req, res);
  });
  router.get(`${base}/:id`, ...guard, async (req, res) => {
    await getInventoryTransfer(req, res);
  });
  router.post(`${base}/:id/receive`, ...guard, async (req, res) => {
    await receiveInventoryTransfer(req, res);
  });
  router.post(`${base}/:id/complete`, ...guard, async (req, res) => {
    await receiveInventoryTransfer(req, res);
  });
  router.post(`${base}/:id/cancel`, ...guard, async (req, res) => {
    await cancelInventoryTransfer(req, res);
  });
  router.delete(`${base}/:id`, ...guard, async (req, res) => {
    await cancelInventoryTransfer(req, res);
  });
}

// Stock count sheets
router.get("/counts", ...guard, async (req, res) => {
  await listInventoryCounts(req, res);
});
router.post("/counts", ...guard, async (req, res) => {
  await createInventoryCount(req, res);
});
router.get("/counts/:id", ...guard, async (req, res) => {
  await getInventoryCount(req, res);
});
router.patch("/counts/:id", ...guard, async (req, res) => {
  await updateInventoryCount(req, res);
});
router.post("/counts/:id/post", ...guard, async (req, res) => {
  await postInventoryCount(req, res);
});
router.post("/counts/:id/cancel", ...guard, async (req, res) => {
  await cancelInventoryCount(req, res);
});

// GET /api/inventory/alerts - low stock alerts
router.get("/alerts", ...guard, async (req, res) => {
  await listLowStockAlerts(req, res);
});

// GET /api/inventory/transactions - auditable stock movement log
router.get("/transactions", ...guard, async (req, res) => {
  await listInventoryTransactions(req, res);
});

// POST /api/inventory/transactions - record a manual stock movement
router.post("/transactions", ...guard, async (req, res) => {
  await recordInventoryTransaction(req, res);
});

// GET /api/inventory/usage - list usage mappings
router.get("/usage", ...guard, async (req, res) => {
  await listInventoryUsage(req, res);
});

// POST /api/inventory/usage - create a usage mapping
router.post("/usage", ...guard, async (req, res) => {
  await createInventoryUsage(req, res);
});

// DELETE /api/inventory/usage/:id - remove a usage mapping
router.delete("/usage/:id", ...guard, async (req, res) => {
  await deleteInventoryUsage(req, res);
});

// GET /api/inventory/expiring - items expiring within ?days
router.get("/expiring", ...guard, async (req, res) => {
  await listExpiringItems(req, res);
});

// GET /api/inventory/lots - list batches (lots) with remaining stock
router.get("/lots", ...guard, async (req, res) => {
  await listLots(req, res);
});

// POST /api/inventory/expire - waste expired lots
router.post("/expire", ...guard, async (req, res) => {
  await expireLots(req, res);
});

// GET /api/inventory/reorder - items at or below reorder point
router.get("/reorder", ...guard, async (req, res) => {
  await listReorderItems(req, res);
});

router.post("/reorder/run", ...guard, async (req, res) => {
  await runReorderCheck(req, res);
});

router.get("/forecast", ...guard, async (req, res) => {
  await inventoryForecast(req, res);
});

// Suggested purchase quantities from usage, stock and open purchase orders.
router.get("/suggestions", ...guard, async (req, res) => {
  await inventorySuggestions(req, res);
});
router.post("/suggestions/order", ...guard, async (req, res) => {
  await createSuggestionsOrder(req, res);
});

// Purchase orders
router.get("/purchase-orders", ...guard, async (req, res) => {
  await listPurchaseOrders(req, res);
});
router.post("/purchase-orders", ...guard, async (req, res) => {
  await createPurchaseOrder(req, res);
});
router.get("/purchase-orders/:id", ...guard, async (req, res) => {
  await getPurchaseOrder(req, res);
});
router.post("/purchase-orders/:id/receive", ...guard, async (req, res) => {
  await receivePurchaseOrder(req, res);
});

// GET /api/inventory/supplier-performance
router.get("/supplier-performance", ...guard, async (req, res) => {
  await supplierPerformance(req, res);
});

// Raw materials API aliases under /api/inventory/materials
router.get("/materials", ...guard, async (req, res) => {
  await listInventory(req, res);
});
router.post("/materials", ...guard, async (req, res) => {
  await createInventoryItem(req, res);
});
router.get("/materials/import/template", ...guard, (req, res) => {
  importMaterialsTemplate(req, res);
});
router.post("/materials/import", ...guard, async (req, res) => {
  await importMaterials(req, res);
});
router.get("/materials/kpi", ...guard, async (req, res) => {
  await materialsKpi(req, res);
});
router.get("/materials/:item_id/movements", ...guard, async (req, res) => {
  await listInventoryTransactions(req, res);
});
router.patch("/materials/:id", ...guard, async (req, res) => {
  await updateInventoryItem(req, res);
});
router.delete("/materials/:id", ...guard, async (req, res) => {
  await deleteInventoryItem(req, res);
});

// PATCH /api/inventory/:id - update an inventory item (unit_cost, ...)
router.delete("/:id", ...guard, async (req, res) => {
  await deleteInventoryItem(req, res);
});
router.get("/waste/report", ...guard, async (req, res) => {
  await wasteReport(req, res);
});
router.get("/categories", ...guard, async (req, res) => {
  await listInventoryCategories(req, res);
});
router.post("/categories", ...guard, async (req, res) => {
  await createInventoryCategory(req, res);
});
router.delete("/categories/:id", ...guard, async (req, res) => {
  await deleteInventoryCategory(req, res);
});

router.patch("/:id", ...guard, async (req, res) => {
  await updateInventoryItem(req, res);
});

module.exports = router;

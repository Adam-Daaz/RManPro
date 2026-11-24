"use strict";

const express = require("express");

const { authorizeRoles } = require("../middleware/auth");
const { validate } = require("../middleware/validate");
const { inventoryItemCreateSchema, inventoryAdjustSchema, bulkPurchaseSchema } = require("../schemas/inventory");
const c = require("../controllers/inventory");

// المصادقة تُطبَّق في app.js على كل /api.
const router = express.Router();
const readers = authorizeRoles("chef", "cashier", "manager", "admin");
const managers = authorizeRoles("manager", "admin");

router.get("/", readers, c.listInventory);
router.get("/alerts", readers, c.listLowStockAlerts);
router.get("/report", managers, c.inventoryReport);
router.post("/", managers, validate(inventoryItemCreateSchema), c.createItem);
router.post("/bulk-purchase", managers, validate(bulkPurchaseSchema), c.bulkPurchase);
router.post("/:id/adjust", managers, validate(inventoryAdjustSchema), c.adjustItem);
router.get("/:id/transactions", managers, c.itemTransactions);

module.exports = router;

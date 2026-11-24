"use strict";

const express = require("express");

const { authorizeRoles } = require("../middleware/auth");
const { validate } = require("../middleware/validate");
const { splitCreateSchema, splitPaySchema, mergeSchema, transferSchema } = require("../schemas/split");
const c = require("../controllers/splits");

// المصادقة تُطبَّق في app.js على كل /api. يُركَّب على /api/orders.
const router = express.Router();
const cashiers = authorizeRoles("cashier", "manager", "admin");

router.post("/:id/splits", cashiers, validate(splitCreateSchema), c.createSplits);
router.get("/:id/splits", authorizeRoles("waiter", "cashier", "manager", "admin"), c.listSplits);
router.post("/:id/splits/:splitId/pay", cashiers, validate(splitPaySchema), c.paySplit);
router.delete("/:id/splits/:splitId", cashiers, c.cancelSplits);
router.post("/:id/merge", cashiers, validate(mergeSchema), c.mergeOrder);
router.post("/:id/transfer", authorizeRoles("waiter", "cashier", "manager", "admin"), validate(transferSchema), c.transferOrder);

module.exports = router;

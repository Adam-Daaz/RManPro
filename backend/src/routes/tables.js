"use strict";

const express = require("express");

const { authorizeRoles } = require("../middleware/auth");
const { validate } = require("../middleware/validate");
const s = require("../schemas/admin");
const c = require("../controllers/tables");

// المصادقة تُطبَّق في app.js على كل /api.
const router = express.Router();
const managers = authorizeRoles("manager", "admin");
const floor = authorizeRoles("waiter", "cashier", "manager", "admin");

router.get("/", c.listTables);
router.post("/", managers, validate(s.tableCreateSchema), c.createTable);
router.get("/:id", c.getTable);
router.patch("/:id/status", floor, validate(s.tableStatusSchema), c.setTableStatus); // قبل "/:id"
router.patch("/:id", managers, validate(s.tableUpdateSchema), c.updateTable);
router.delete("/:id", managers, c.deleteTable);

module.exports = router;

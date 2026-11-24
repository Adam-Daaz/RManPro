"use strict";

const express = require("express");

const { authorizeRoles } = require("../middleware/auth");
const { validate } = require("../middleware/validate");
const { shiftOpenSchema, shiftCloseSchema } = require("../schemas/shift");
const c = require("../controllers/shifts");

// المصادقة تُطبَّق في app.js على كل /api.
const router = express.Router();
const staffRoles = authorizeRoles("cashier", "manager", "admin");
const managerRoles = authorizeRoles("manager", "admin");

router.get("/current", staffRoles, c.currentShift);
router.post("/open", staffRoles, validate(shiftOpenSchema), c.openShift);
router.get("/report/differences", managerRoles, c.differenceReport); // قبل "/:id" عمدًا
router.get("/", staffRoles, c.listShifts);
router.get("/:id", staffRoles, c.getShift);
router.get("/:id/orders", staffRoles, c.shiftOrders);
router.post("/:id/close", staffRoles, validate(shiftCloseSchema), c.closeShift);
router.patch("/:id/approve", managerRoles, c.approveShift);

module.exports = router;

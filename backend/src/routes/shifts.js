"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const { currentShift, openShift, closeShift, listShifts, shiftOrders, differenceReport } = require("../controllers/shifts");

const router = express.Router();

// GET /api/shifts/current - current open shift
router.get("/current", authenticateToken, authorizeRoles("admin", "manager", "cashier"), async (req, res) => {
  await currentShift(req, res);
});

// POST /api/shifts/open - open new shift
router.post("/open", authenticateToken, authorizeRoles("admin", "manager", "cashier"), async (req, res) => {
  await openShift(req, res);
});

// POST /api/shifts/:id/close - close shift
router.post("/:id/close", authenticateToken, authorizeRoles("admin", "manager", "cashier"), async (req, res) => {
  await closeShift(req, res);
});

// GET /api/shifts - list shifts
router.get("/", authenticateToken, authorizeRoles("admin", "manager", "cashier"), async (req, res) => {
  await listShifts(req, res);
});

// GET /api/shifts/:id/orders - orders for shift
router.get("/:id/orders", authenticateToken, authorizeRoles("admin", "manager", "cashier"), async (req, res) => {
  await shiftOrders(req, res);
});

// GET /api/shifts/report/differences - difference report
router.get("/report/differences", authenticateToken, authorizeRoles("admin", "manager", "cashier"), async (req, res) => {
  await differenceReport(req, res);
});

module.exports = router;
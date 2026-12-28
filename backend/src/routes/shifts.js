"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  currentShift,
  openShift,
  closeShift,
  shiftSummary,
  listShifts,
  shiftOrders,
  differenceReport,
  createCashMovement,
  listCashMovements,
} = require("../controllers/shifts");
const { cashMovementCreateSchema } = require("../schemas");
const { validate } = require("../middleware/validate");

const router = express.Router();

// GET /api/shifts/current - current open shift
router.get("/current", authenticateToken, authorizeRoles("admin", "manager", "cashier"), async (req, res) => {
  await currentShift(req, res);
});

// POST /api/shifts/open - open new shift
router.post("/open", authenticateToken, authorizeRoles("admin", "manager", "cashier"), async (req, res) => {
  await openShift(req, res);
});

// GET /api/shifts/:id/summary - shift summary for printing (same figures as close)
router.get("/:id/summary", authenticateToken, authorizeRoles("admin", "manager", "cashier"), async (req, res) => {
  await shiftSummary(req, res);
});

// POST /api/shifts/:id/close - close shift
router.post("/:id/close", authenticateToken, authorizeRoles("admin", "manager", "cashier"), async (req, res) => {
  await closeShift(req, res);
});

// POST /api/shifts/:id/cash-movements - cash paid out of the drawer or dropped to the safe
router.post(
  "/:id/cash-movements",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier"),
  validate(cashMovementCreateSchema, "body"),
  async (req, res) => {
    await createCashMovement(req, res);
  }
);

// GET /api/shifts/:id/cash-movements - movements and the drawer they explain
router.get("/:id/cash-movements", authenticateToken, authorizeRoles("admin", "manager", "cashier"), async (req, res) => {
  await listCashMovements(req, res);
});

// GET /api/shifts - list shifts
router.get("/", authenticateToken, authorizeRoles("admin", "manager", "cashier"), async (req, res) => {
  await listShifts(req, res);
});

// GET /api/shifts/:id/orders - orders for shift
router.get("/:id/orders", authenticateToken, authorizeRoles("admin", "manager", "cashier"), async (req, res) => {
  await shiftOrders(req, res);
});

// GET /api/shifts/report/differences - difference report (managers only)
router.get("/report/differences", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await differenceReport(req, res);
});

module.exports = router;
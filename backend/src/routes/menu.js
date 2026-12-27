"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  listMenu,
  publicMenu,
  createCategory,
  updateCategory,
  deleteCategory,
  createMenuItem,
  updateMenuItem,
  deleteMenuItem,
  setItemAvailability,
  listBranchPrices,
  setBranchPrice,
  deleteBranchPrice,
} = require("../controllers/menu");

const router = express.Router();
const mgmt = authorizeRoles("manager", "admin");

// GET /api/menu/public - customer-facing menu (no auth)
router.get("/public", async (req, res) => {
  await publicMenu(req, res);
});

// GET /api/menu - list categories and items
router.get("/", authenticateToken, async (req, res) => {
  await listMenu(req, res);
});

router.post("/categories", authenticateToken, mgmt, async (req, res) => {
  await createCategory(req, res);
});

router.patch("/categories/:id", authenticateToken, mgmt, async (req, res) => {
  await updateCategory(req, res);
});

router.delete("/categories/:id", authenticateToken, mgmt, async (req, res) => {
  await deleteCategory(req, res);
});

router.post("/items", authenticateToken, mgmt, async (req, res) => {
  await createMenuItem(req, res);
});

router.patch("/items/:id", authenticateToken, mgmt, async (req, res) => {
  await updateMenuItem(req, res);
});

router.delete("/items/:id", authenticateToken, mgmt, async (req, res) => {
  await deleteMenuItem(req, res);
});

// Prep-time estimates (Atlas phase 5): the average minutes per item over the
// last N days. The KDS, the POS and the QR page all read this.
const { prepEstimates } = require("../controllers/prep-estimate");

router.get(
  "/prep-estimates",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier", "waiter", "chef"),
  (req, res) => prepEstimates(req, res)
);

// Margin guardrails (Atlas phase 4): the open alerts, a manual check, and a
// manager closing an alert after a price change.
const { runCheck, listAlerts, resolveAlert } = require("../controllers/margin");

router.get("/margin-alerts", authenticateToken, mgmt, (req, res) => listAlerts(req, res));
router.post("/margin-check", authenticateToken, mgmt, (req, res) => runCheck(req, res));
router.patch("/margin-alerts/:id/resolve", authenticateToken, mgmt, (req, res) =>
  resolveAlert(req, res)
);

// The sold-out switch: any line role, kitchen included, but not the whole menu.
router.patch(
  "/items/:id/availability",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier", "waiter", "chef"),
  async (req, res) => {
    await setItemAvailability(req, res);
  }
);

// Branch-specific price overrides (P9).
router.get("/items/:id/branch-prices", authenticateToken, mgmt, async (req, res) => {
  await listBranchPrices(req, res);
});
router.put("/items/:id/branch-prices/:branchId", authenticateToken, mgmt, async (req, res) => {
  await setBranchPrice(req, res);
});
router.delete("/items/:id/branch-prices/:branchId", authenticateToken, mgmt, async (req, res) => {
  await deleteBranchPrice(req, res);
});

module.exports = router;

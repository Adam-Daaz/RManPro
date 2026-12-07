"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  listCustomers,
  getCustomer,
  getCustomerOrders,
  createCustomer,
  updateCustomer,
  adjustLoyalty,
  redeemLoyalty,
  customerInsights,
  customerInsightsAggregate,
} = require("../controllers/customers");

const router = express.Router();

router.get("/", authenticateToken, async (req, res) => {
  await listCustomers(req, res);
});

// GET /api/customers/insights - aggregate customer insights
router.get("/insights", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await customerInsightsAggregate(req, res);
});

router.get("/:id", authenticateToken, async (req, res) => {
  await getCustomer(req, res);
});

router.get("/:id/orders", authenticateToken, async (req, res) => {
  await getCustomerOrders(req, res);
});

// GET /api/customers/:id/insights
router.get("/:id/insights", authenticateToken, async (req, res) => {
  await customerInsights(req, res);
});

// POST /api/customers/:id/loyalty/redeem
router.post(
  "/:id/loyalty/redeem",
  authenticateToken,
  authorizeRoles("cashier", "manager", "admin"),
  async (req, res) => {
    await redeemLoyalty(req, res);
  }
);

router.post("/", authenticateToken, async (req, res) => {
  await createCustomer(req, res);
});

router.patch("/:id", authenticateToken, async (req, res) => {
  await updateCustomer(req, res);
});

router.post(
  "/:id/loyalty",
  authenticateToken,
  authorizeRoles("cashier", "manager", "admin"),
  async (req, res) => {
    await adjustLoyalty(req, res);
  }
);

module.exports = router;
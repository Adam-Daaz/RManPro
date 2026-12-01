"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  createDiscount,
  listDiscounts,
  validateDiscountCode,
  applyDiscount,
  removeDiscount,
} = require("../controllers/discounts");

const router = express.Router();

// POST /api/discounts - Define promotion code or offer
// Auth: required (admin)
router.post(
  "/discounts",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier"),
  async (req, res) => {
    await createDiscount(req, res);
  }
);

// GET /api/discounts - List discounts with optional filters
// Auth: optional (public can view active discounts)
router.get("/discounts", async (req, res) => {
  await listDiscounts(req, res);
});

// GET /api/discounts/validate - Validate discount code for POS
// Auth: optional (POS needs to validate codes)
router.get("/discounts/validate", authenticateToken, authorizeRoles("admin", "manager", "cashier"), async (req, res) => {
  await validateDiscountCode(req, res);
});

// POST /api/orders/:id/discounts - Apply discount to order
// Auth: required (cashier/manager)
router.post(
  "/orders/:id/discounts",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier"),
  async (req, res) => {
    await applyDiscount(req, res);
  }
);

// DELETE /api/orders/:id/discounts/:rowId - Remove discount line
// Auth: required (cashier/manager)
router.delete(
  "/orders/:id/discounts/:rowId",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier"),
  async (req, res) => {
    await removeDiscount(req, res);
  }
);

module.exports = router;
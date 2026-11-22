"use strict";

const express = require("express");
const { authenticateToken } = require("../middleware/auth");
const {
  createDiscount,
  listDiscounts,
  validateDiscountCode,
  applyDiscount,
  removeDiscount,
} = require("../controllers/discounts");

const router = express.Router();
const orderRouter = express.Router();

// POST /api/discounts - Define promotion code or offer
// Auth: required (admin)
router.post(
  "/",
  authenticateToken,
  express.json({ limit: "1mb" }),
  async (req, res) => {
    await createDiscount(req, res);
  }
);

// GET /api/discounts - List discounts with optional filters
// Auth: optional (public can view active discounts)
router.get("/", async (req, res) => {
  await listDiscounts(req, res);
});

// GET /api/discounts/validate - Validate discount code for POS
// Auth: optional (POS needs to validate codes)
router.get("/validate", authenticateToken, async (req, res) => {
  await validateDiscountCode(req, res);
});

// POST /api/orders/:id/discounts - Apply discount to order
// Auth: required (cashier/manager)
orderRouter.post(
  "/:id/discounts",
  authenticateToken,
  express.json({ limit: "1mb" }),
  async (req, res) => {
    await applyDiscount(req, res);
  }
);

// DELETE /api/orders/:id/discounts/:rowId - Remove discount line
// Auth: required (cashier/manager)
orderRouter.delete(
  "/:id/discounts/:rowId",
  authenticateToken,
  async (req, res) => {
    await removeDiscount(req, res);
  }
);

module.exports = router;
module.exports.orderRouter = orderRouter;
"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  createDiscount,
  listDiscounts,
  validateDiscountCode,
  applyDiscount,
  removeDiscount,
  updateDiscount,
  deleteDiscount,
  autoApplyPromotions,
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

// GET /api/discounts - List discounts for the signed-in restaurant
// Auth: required (POS surface); a public menu endpoint, if ever needed,
// must resolve the restaurant explicitly instead of returning every row.
router.get(
  "/discounts",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier", "waiter"),
  async (req, res) => {
    await listDiscounts(req, res);
  }
);

// GET /api/discounts/validate - Validate discount code for POS
// Auth: required (POS needs to validate codes)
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

// PATCH /api/discounts/:id - Update promotion
router.patch(
  "/discounts/:id",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  async (req, res) => {
    await updateDiscount(req, res);
  }
);

// DELETE /api/discounts/:id - Disable/remove promotion
router.delete(
  "/discounts/:id",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  async (req, res) => {
    await deleteDiscount(req, res);
  }
);

// POST /api/orders/:id/promotions/auto-apply (and aliases)
for (const path of ["/orders/:id/promotions/auto-apply", "/orders/:id/promotions/apply", "/orders/:id/auto-discounts", "/orders/:id/apply-promotions"]) {
  router.post(path, authenticateToken, authorizeRoles("admin", "manager", "cashier"), async (req, res) => {
    await autoApplyPromotions(req, res);
  });
}

module.exports = router;
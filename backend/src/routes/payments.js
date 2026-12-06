"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const { paymentCreateSchema, refundCreateSchema } = require("../schemas");
const { validate } = require("../middleware/validate");

const {
  addPayment,
  getPayments,
  createRefund,
  listRefunds,
  approveRefund,
} = require("../controllers/payments");

const router = express.Router();

// POST /api/orders/:id/payments - Add payment to order
// Auth: required (cashier/manager)
router.post(
  "/orders/:id/payments",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier"),
  validate(paymentCreateSchema, "body"),
  async (req, res) => {
    // req.body is Zod-validated; controller reads req.params and req.body internally
    await addPayment(req, res);
  }
);

// GET /api/orders/:id/payments - Get payments for order
// Auth: required
router.get("/orders/:id/payments", authenticateToken, authorizeRoles("admin", "manager", "cashier"), async (req, res) => {
  await getPayments(req, res);
});

// POST /api/orders/:id/refund - Create refund
// Auth: required
router.post(
  "/orders/:id/refund",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier"),
  validate(refundCreateSchema, "body"),
  async (req, res) => {
    await createRefund(req, res);
  }
);

// GET /api/refunds - List refunds for the signed-in restaurant
// Auth: required (cashier/manager/admin)
router.get(
  "/refunds",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier"),
  async (req, res) => {
    await listRefunds(req, res);
  }
);

// PATCH /api/refunds/:id/approve - Approve/reject refund
// Auth: required (manager/admin) - a cashier must not approve money out.
router.patch(
  "/refunds/:id/approve",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  async (req, res) => {
    await approveRefund(req, res);
  }
);

module.exports = router;
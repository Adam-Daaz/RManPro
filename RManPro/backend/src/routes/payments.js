"use strict";

const express = require("express");
const { authenticateToken } = require("../middleware/auth");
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
const refundsRouter = express.Router();

// POST /api/orders/:id/payments - Add payment to order
// Auth: required (cashier/manager)
router.post(
  "/:id/payments",
  authenticateToken,
  express.json({ limit: "1mb" }),
  validate(paymentCreateSchema, "body"),
  async (req, res) => {
    // req.body is Zod-validated; controller reads req.params and req.body internally
    await addPayment(req, res);
  }
);

// GET /api/orders/:id/payments - Get payments for order
// Auth: required
router.get("/:id/payments", authenticateToken, async (req, res) => {
  await getPayments(req, res);
});

// POST /api/orders/:id/refund - Create refund
// Auth: required
router.post(
  "/:id/refund",
  authenticateToken,
  express.json({ limit: "1mb" }),
  validate(refundCreateSchema, "body"),
  async (req, res) => {
    await createRefund(req, res);
  }
);

// GET /api/refunds - List refunds
// Auth: optional - can be public or gated later
refundsRouter.get("/refunds", async (req, res) => {
  await listRefunds(req, res);
});

// PATCH /api/refunds/:id/approve - Approve/reject refund
// Auth: required (manager/admin)
refundsRouter.patch("/refunds/:id/approve", authenticateToken, async (req, res) => {
  await approveRefund(req, res);
});

module.exports = router;
module.exports.refundsRouter = refundsRouter;
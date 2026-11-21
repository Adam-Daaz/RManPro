"use strict";

const express = require("express");
const { addPayment, getPayments, createRefund, listRefunds, approveRefund } = require("../controllers/payments");

const router = express.Router();

// POST /api/orders/:id/payments - Add payment to order
router.post(
  "/:id/payments",
  express.json({ limit: "1mb" }),
  async (req, res) => {
    await addPayment(req, res);
  }
);

// GET /api/orders/:id/payments - Get payments for order
router.get(
  "/:id/payments",
  async (req, res) => {
    await getPayments(req, res);
  }
);

// POST /api/orders/:id/refund - Create refund
router.post(
  "/:id/refund",
  async (req, res) => {
    await createRefund(req, res);
  }
);

// GET /api/refunds - List refunds
router.get("/refunds", async (req, res) => {
  await listRefunds(req, res);
});

// PATCH /api/refunds/:id/approve - Approve/reject refund
router.patch(
  "/refunds/:id/approve",
  async (req, res) => {
    await approveRefund(req, res);
  }
);

module.exports = router;
"use strict";

const express = require("express");
const {
  createOrder,
  createPublicOrder,
  changeOrderStatus,
  payOrder,
  getOrderStatusHistory,
  listOrders,
} = require("../controllers/orders");
const { issueInvoice, getInvoice, createCreditNote } = require("../controllers/invoices");
const { validate } = require("../middleware/validate");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");

// Input schemas (Zod) - will be created per endpoint
const orderCreateSchema = require("../schemas/order-create").orderCreateSchema;
const orderStatusSchema = require("../schemas/order-status").orderStatusSchema;

const router = express.Router();

// ── POST /api/orders/public - customer self-order (no auth) ─────────────────
router.post("/public", async (req, res) => {
  await createPublicOrder(req, res);
});

// ── GET /api/orders ──────────────────────────────────────────────────────────
// POS + kitchen read the order list; delivery drivers use /api/delivery.
router.get(
  "/",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier", "waiter", "chef"),
  async (req, res) => {
    await listOrders(req, res);
  }
);

// ── POST /api/orders ─────────────────────────────────────────────────────────
router.post(
  "/",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier", "waiter"),
  validate(orderCreateSchema, "body"),
  async (req, res) => {
    await createOrder(req, res);
  }
);

// ── PATCH /api/orders/:id/status ─────────────────────────────────────────────
// POS changes statuses and the kitchen screen (chef) moves tickets along.
router.patch(
  "/:id/status",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier", "waiter", "chef"),
  validate(orderStatusSchema, "body"),
  async (req, res) => {
    await changeOrderStatus(req, res);
  }
);

// ── PATCH /api/orders/:id/pay ────────────────────────────────────────────────
// Collecting payment stays with cashier/manager, matching the payments routes.
router.patch(
  "/:id/pay",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier"),
  async (req, res) => {
    await payOrder(req, res);
  }
);

// ── GET /api/orders/:id/status-history ──────────────────────────────────────
router.get(
  "/:id/status-history",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier", "waiter", "chef"),
  async (req, res) => {
    await getOrderStatusHistory(req, res);
  }
);

// ── GET /api/orders/:id/invoice ─────────────────────────────────────────────
router.get(
  "/:id/invoice",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier"),
  async (req, res) => {
    await getInvoice(req, res);
  }
);

// ── POST /api/orders/:id/invoice/issue ──────────────────────────────────────
router.post(
  "/:id/invoice/issue",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier"),
  async (req, res) => {
    await issueInvoice(req, res);
  }
);

router.post(
  "/:id/credit-note",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  async (req, res) => {
    await createCreditNote(req, res);
  }
);

module.exports = router;
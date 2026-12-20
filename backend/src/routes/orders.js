"use strict";

const express = require("express");
const {
  createOrder,
  addOrderItems,
  createPublicOrder,
  changeOrderStatus,
  changeItemStatus,
  changeItemsStatus,
  cancelOrderItem,
  getOrderStatusHistory,
  listOrders,
  lockOrder,
  unlockOrder,
  emailOrderInvoice,
  publicOrderStatus,
} = require("../controllers/orders");
const { issueInvoice, getInvoice, createCreditNote } = require("../controllers/invoices");
const { validate } = require("../middleware/validate");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const { pool } = require("../db/pool");
const { redeemLoyalty } = require("../controllers/customers");

// Input schemas (Zod) - will be created per endpoint
const orderCreateSchema = require("../schemas/order-create").orderCreateSchema;
const orderStatusSchema = require("../schemas/order-status").orderStatusSchema;
const {
  itemStatusSchema,
  itemsStatusSchema,
  itemCancelSchema,
} = require("../schemas/order-item-status");

const router = express.Router();

// ── POST /api/orders/public - customer self-order (no auth) ─────────────────
router.post("/public", async (req, res) => {
  await createPublicOrder(req, res);
});

// ── GET /api/orders/public/:id - guest status page (no auth) ────────────────
router.get("/public/:id", async (req, res) => {
  await publicOrderStatus(req, res);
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

// ── POST /api/orders/:id/items - add lines before payment ──────────────────
router.post(
  "/:id/items",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier", "waiter"),
  async (req, res) => {
    await addOrderItems(req, res);
  }
);

// ── PATCH /api/orders/:id/items/status - move many lines at once ───────────
router.patch(
  "/:id/items/status",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier", "waiter", "chef"),
  validate(itemsStatusSchema, "body"),
  async (req, res) => {
    await changeItemsStatus(req, res);
  }
);

// ── PATCH /api/orders/:id/items/:itemId/status - one line's readiness ──────
router.patch(
  "/:id/items/:itemId/status",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier", "waiter", "chef"),
  validate(itemStatusSchema, "body"),
  async (req, res) => {
    await changeItemStatus(req, res);
  }
);

// ── POST /api/orders/:id/items/:itemId/cancel - cancel one line ────────────
router.post(
  "/:id/items/:itemId/cancel",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier", "waiter", "chef"),
  validate(itemCancelSchema, "body"),
  async (req, res) => {
    await cancelOrderItem(req, res);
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

// ── POST /api/orders/:id/invoice/email - send the invoice to the customer ───
router.post(
  "/:id/invoice/email",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier"),
  async (req, res) => {
    await emailOrderInvoice(req, res);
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

// POST /api/orders/:id/loyalty/redeem - alias for customer loyalty redemption
router.post(
  "/:id/loyalty/redeem",
  authenticateToken,
  authorizeRoles("cashier", "manager", "admin"),
  async (req, res) => {
    const orderId = req.params.id;
    let custId = req.body && req.body.customer_id;
    if (!custId) {
      const r = await pool.query(
        "SELECT customer_id FROM orders WHERE id = $1 AND restaurant_id = $2",
        [orderId, req.restaurant_id]
      );
      custId = r.rows[0]?.customer_id;
    }
    if (!custId) {
      return res.status(400).json({ error: { code: "validation_error", message: "customer_id is required" } });
    }
    req.body = { ...(req.body || {}), order_id: orderId, customer_id: custId };
    req.params.id = custId;
    await redeemLoyalty(req, res);
  }
);

// ── POST /api/orders/:id/lock - claim a KDS ticket ─────────────────────────
router.post(
  "/:id/lock",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier", "waiter", "chef"),
  async (req, res) => {
    await lockOrder(req, res);
  }
);

// ── DELETE /api/orders/:id/lock - release a KDS ticket ──────────────────────
router.delete(
  "/:id/lock",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier", "waiter", "chef"),
  async (req, res) => {
    await unlockOrder(req, res);
  }
);

module.exports = router;
"use strict";

const express = require("express");
const {
  createOrder,
  changeOrderStatus,
  payOrder,
  getOrderStatusHistory,
  listOrders,
} = require("../controllers/orders");
const { validate } = require("../middleware/validate");
const { authenticateToken } = require("../middleware/auth");

// Input schemas (Zod) - will be created per endpoint
const orderCreateSchema = require("../schemas/order-create").orderCreateSchema;
const orderStatusSchema = require("../schemas/order-status").orderStatusSchema;

const router = express.Router();

// ── GET /api/orders ──────────────────────────────────────────────────────────
router.get(
  "/",
  authenticateToken,
  async (req, res) => {
    await listOrders(req, res);
  }
);

// ── POST /api/orders ─────────────────────────────────────────────────────────
router.post(
  "/",
  authenticateToken,
  validate(orderCreateSchema, "body"),
  async (req, res) => {
    await createOrder(req, res);
  }
);

// ── PATCH /api/orders/:id/status ─────────────────────────────────────────────
router.patch(
  "/:id/status",
  authenticateToken,
  validate(orderStatusSchema, "body"),
  async (req, res) => {
    await changeOrderStatus(req, res);
  }
);

// ── PATCH /api/orders/:id/pay ────────────────────────────────────────────────
router.patch(
  "/:id/pay",
  authenticateToken,
  async (req, res) => {
    await payOrder(req, res);
  }
);

// ── GET /api/orders/:id/status-history ──────────────────────────────────────
router.get(
  "/:id/status-history",
  authenticateToken,
  async (req, res) => {
    await getOrderStatusHistory(req, res);
  }
);

module.exports = router;
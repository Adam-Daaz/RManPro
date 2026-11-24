"use strict";

const express = require("express");

const {
  createOrder,
  listOrders,
  getOrder,
  changeOrderStatus,
  payOrder,
  getOrderStatusHistory,
} = require("../controllers/orders");
const { authorizeRoles } = require("../middleware/auth");
const { validate } = require("../middleware/validate");
const { orderCreateSchema } = require("../schemas/order-create");
const { orderStatusSchema } = require("../schemas/order-status");
const { paymentCreateSchema } = require("../schemas/payment-create");

// المصادقة تُطبَّق في app.js على كل /api (ما عدا /api/auth و /api/docs).
const router = express.Router();

router.get("/", listOrders);
router.post("/", validate(orderCreateSchema, "body"), createOrder);
router.get("/:id", getOrder);
router.patch("/:id/status", validate(orderStatusSchema, "body"), changeOrderStatus);
router.patch("/:id/pay", authorizeRoles("cashier", "manager", "admin"), validate(paymentCreateSchema, "body"), payOrder);
router.get("/:id/status-history", getOrderStatusHistory);

module.exports = router;

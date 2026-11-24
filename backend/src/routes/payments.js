"use strict";

const express = require("express");

const { authorizeRoles } = require("../middleware/auth");
const { validate } = require("../middleware/validate");
const { paymentCreateSchema } = require("../schemas/payment-create");
const { refundCreateSchema, refundDecisionSchema } = require("../schemas/refund-create");
const {
  createPayment,
  getOrderPayments,
  createRefund,
  listRefunds,
  approveRefund,
} = require("../controllers/payments");

// المصادقة تُطبَّق في app.js على كل /api.
const router = express.Router(); //        يُركَّب على /api/orders
const refundsRouter = express.Router(); //  يُركَّب على /api

router.post("/:id/payments", authorizeRoles("cashier", "manager", "admin"), validate(paymentCreateSchema), createPayment);
router.get("/:id/payments", getOrderPayments);
router.post("/:id/refund", authorizeRoles("cashier", "manager", "admin"), validate(refundCreateSchema), createRefund);

refundsRouter.get("/refunds", listRefunds);
refundsRouter.patch("/refunds/:id/approve", authorizeRoles("manager", "admin"), validate(refundDecisionSchema), approveRefund);

module.exports = router;
module.exports.refundsRouter = refundsRouter;

"use strict";

const express = require("express");

const { authorizeRoles } = require("../middleware/auth");
const { validate } = require("../middleware/validate");
const { discountCreateSchema, discountUpdateSchema, orderDiscountSchema } = require("../schemas/discount");
const c = require("../controllers/discounts");

// المصادقة تُطبَّق في app.js على كل /api.
const router = express.Router(); //      يُركَّب على /api/discounts
const orderRouter = express.Router(); //  يُركَّب على /api/orders
const staff = authorizeRoles("cashier", "manager", "admin");
const managers = authorizeRoles("manager", "admin");

router.get("/validate", staff, c.validateDiscount); // قبل "/:id" عمدًا
router.get("/", staff, c.listDiscounts);
router.post("/", managers, validate(discountCreateSchema), c.createDiscount);
router.patch("/:id", managers, validate(discountUpdateSchema), c.updateDiscount);
router.delete("/:id", managers, c.deactivateDiscount);

orderRouter.post("/:id/discounts", staff, validate(orderDiscountSchema), c.applyOrderDiscount);
orderRouter.delete("/:id/discounts/:rowId", staff, c.removeOrderDiscount);

module.exports = router;
module.exports.orderRouter = orderRouter;

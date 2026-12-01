"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  listCustomers,
  getCustomer,
  getCustomerOrders,
  createCustomer,
  updateCustomer,
  adjustLoyalty,
} = require("../controllers/customers");

const router = express.Router();

router.get("/", authenticateToken, async (req, res) => {
  await listCustomers(req, res);
});

router.get("/:id", authenticateToken, async (req, res) => {
  await getCustomer(req, res);
});

router.get("/:id/orders", authenticateToken, async (req, res) => {
  await getCustomerOrders(req, res);
});

router.post("/", authenticateToken, async (req, res) => {
  await createCustomer(req, res);
});

router.patch("/:id", authenticateToken, async (req, res) => {
  await updateCustomer(req, res);
});

router.post(
  "/:id/loyalty",
  authenticateToken,
  authorizeRoles("cashier", "manager", "admin"),
  async (req, res) => {
    await adjustLoyalty(req, res);
  }
);

module.exports = router;
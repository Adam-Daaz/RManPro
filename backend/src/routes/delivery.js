"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  listDeliveryOrders,
  getDeliveryOrder,
  listDrivers,
  assignDriver,
  updateDeliveryStatus,
  myDeliveryOrders,
} = require("../controllers/delivery");

const router = express.Router();

router.get("/orders", authenticateToken, async (req, res) => {
  await listDeliveryOrders(req, res);
});

router.get("/orders/:id", authenticateToken, async (req, res) => {
  await getDeliveryOrder(req, res);
});

router.get("/drivers", authenticateToken, authorizeRoles("cashier", "manager", "admin"), async (req, res) => {
  await listDrivers(req, res);
});

router.get("/my-orders", authenticateToken, async (req, res) => {
  await myDeliveryOrders(req, res);
});

router.post("/:id/assign", authenticateToken, authorizeRoles("cashier", "manager", "admin"), async (req, res) => {
  await assignDriver(req, res);
});

router.patch("/:id/status", authenticateToken, async (req, res) => {
  await updateDeliveryStatus(req, res);
});

module.exports = router;
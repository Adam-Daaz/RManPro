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

// Dispatch board: drivers have /my-orders instead.
const dispatchRoles = authorizeRoles("admin", "manager", "cashier");

router.get("/orders", authenticateToken, dispatchRoles, async (req, res) => {
  await listDeliveryOrders(req, res);
});

router.get("/orders/:id", authenticateToken, dispatchRoles, async (req, res) => {
  await getDeliveryOrder(req, res);
});

router.get("/drivers", authenticateToken, authorizeRoles("cashier", "manager", "admin"), async (req, res) => {
  await listDrivers(req, res);
});

// Scoped to the caller's own id, so it is safe for any signed-in user; the
// driver page is also open to admin/manager, who simply get an empty list.
router.get("/my-orders", authenticateToken, async (req, res) => {
  await myDeliveryOrders(req, res);
});

router.post("/:id/assign", authenticateToken, authorizeRoles("cashier", "manager", "admin"), async (req, res) => {
  await assignDriver(req, res);
});

// A driver may only update a delivery assigned to them; the controller enforces that.
router.patch(
  "/:id/status",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier", "driver"),
  async (req, res) => {
    await updateDeliveryStatus(req, res);
  }
);

module.exports = router;
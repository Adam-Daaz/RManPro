"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  listChannels,
  createChannel,
  updateChannel,
  mapItem,
  listMap,
  listAggregatorOrders,
  intakeOrder,
} = require("../controllers/aggregators");

const router = express.Router();

// Partner intake: the channel key in x-api-key stands in for a staff login.
router.post("/:provider/orders", express.json({ limit: "256kb" }), async (req, res) => {
  await intakeOrder(req, res);
});

const mgmt = authorizeRoles("admin", "manager");
router.get("/", authenticateToken, mgmt, async (req, res) => { await listChannels(req, res); });
router.post("/", authenticateToken, mgmt, async (req, res) => { await createChannel(req, res); });
router.patch("/:id", authenticateToken, mgmt, async (req, res) => { await updateChannel(req, res); });
router.get("/:id/map", authenticateToken, mgmt, async (req, res) => { await listMap(req, res); });
router.put("/:id/map", authenticateToken, mgmt, async (req, res) => { await mapItem(req, res); });
router.get("/orders/log", authenticateToken, mgmt, async (req, res) => {
  await listAggregatorOrders(req, res);
});

module.exports = router;

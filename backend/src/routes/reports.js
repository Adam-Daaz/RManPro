"use strict";

const express = require("express");
const { authenticateToken } = require("../middleware/auth");
const { kpis, sales, topItems, paymentBreakdown, hourly, orderTypes } = require("../controllers/reports");

const router = express.Router();

router.get("/kpis", authenticateToken, async (req, res) => { await kpis(req, res); });
router.get("/sales", authenticateToken, async (req, res) => { await sales(req, res); });
router.get("/top-items", authenticateToken, async (req, res) => { await topItems(req, res); });
router.get("/payment-breakdown", authenticateToken, async (req, res) => { await paymentBreakdown(req, res); });
router.get("/hourly", authenticateToken, async (req, res) => { await hourly(req, res); });
router.get("/order-types", authenticateToken, async (req, res) => { await orderTypes(req, res); });

module.exports = router;
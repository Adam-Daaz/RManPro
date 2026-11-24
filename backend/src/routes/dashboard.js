"use strict";

const express = require("express");

const { authorizeRoles } = require("../middleware/auth");
const { overview, recentOrders } = require("../controllers/dashboard");

// المصادقة تُطبَّق في app.js على كل /api.
const router = express.Router();
const managers = authorizeRoles("manager", "admin");

router.get("/overview", managers, overview);
router.get("/recent-orders", managers, recentOrders);

module.exports = router;

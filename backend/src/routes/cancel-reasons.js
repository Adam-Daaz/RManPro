"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const { listReasons, createReason, updateReason } = require("../controllers/cancel-reasons");

const router = express.Router();
const readers = authorizeRoles("admin", "manager", "cashier", "waiter", "chef");
const mgmt = authorizeRoles("admin", "manager");

router.get("/", authenticateToken, readers, listReasons);
router.post("/", authenticateToken, mgmt, createReason);
router.patch("/:id", authenticateToken, mgmt, updateReason);

module.exports = router;

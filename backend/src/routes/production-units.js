"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  listUnits,
  createUnit,
  updateUnit,
  deleteUnit,
  resolveUnit,
  getSettings,
  updateSettings,
} = require("../controllers/production-units");

const router = express.Router();
const readers = authorizeRoles("admin", "manager", "cashier", "waiter", "chef");
const mgmt = authorizeRoles("admin", "manager");

// Fixed paths first so "settings" and "resolve" are never read as an :id.
router.get("/settings", authenticateToken, readers, getSettings);
router.patch("/settings", authenticateToken, mgmt, updateSettings);
router.get("/resolve", authenticateToken, mgmt, resolveUnit);

router.get("/", authenticateToken, readers, listUnits);
router.post("/", authenticateToken, mgmt, createUnit);
router.patch("/:id", authenticateToken, mgmt, updateUnit);
router.delete("/:id", authenticateToken, mgmt, deleteUnit);

module.exports = router;

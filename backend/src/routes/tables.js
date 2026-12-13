"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const { listTables, updateTable, getTableQr } = require("../controllers/tables");

const router = express.Router();

// Tables are a POS surface (no kitchen or driver access).
const posRoles = authorizeRoles("admin", "manager", "cashier", "waiter");

// GET /api/tables - list all tables
router.get("/", authenticateToken, posRoles, async (req, res) => {
  await listTables(req, res);
});

// GET /api/tables/:id/qr - self-order QR image for the table card
router.get("/:id/qr", authenticateToken, authorizeRoles("admin", "manager"), async (req, res) => {
  await getTableQr(req, res);
});

// PATCH /api/tables/:id - update table status
router.patch("/:id", authenticateToken, posRoles, async (req, res) => {
  await updateTable(req, res);
});

module.exports = router;
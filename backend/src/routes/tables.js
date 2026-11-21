"use strict";

const express = require("express");
const { authenticateToken } = require("../middleware/auth");
const { listTables, updateTable } = require("../controllers/tables");

const router = express.Router();

// GET /api/tables - list all tables
router.get("/", authenticateToken, async (req, res) => {
  await listTables(req, res);
});

// PATCH /api/tables/:id - update table status
router.patch("/:id", authenticateToken, async (req, res) => {
  await updateTable(req, res);
});

module.exports = router;
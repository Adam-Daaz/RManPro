"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const { createSplit, listSplits, paySplit, cancelSplit } = require("../controllers/splits");

const router = express.Router();

// POST /api/orders/:id/splits - Divide order into splits
// Auth: required (cashier/manager)
router.post(
  "/:id/splits",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier"),
  async (req, res) => {
    await createSplit(req, res);
  }
);

// GET /api/orders/:id/splits - List splits for order
// Auth: required (POS surface)
router.get(
  "/:id/splits",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier", "waiter"),
  async (req, res) => {
    await listSplits(req, res);
  }
);

// POST /api/orders/:id/splits/:splitId/pay - Pay a specific split
// Auth: required (cashier/manager)
router.post(
  "/:id/splits/:splitId/pay",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier"),
  async (req, res) => {
    await paySplit(req, res);
  }
);

// DELETE /api/orders/:id/splits/:splitId - Cancel a split before payment
// Auth: required (cashier/manager)
router.delete(
  "/:id/splits/:splitId",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier"),
  async (req, res) => {
    await cancelSplit(req, res);
  }
);

module.exports = router;
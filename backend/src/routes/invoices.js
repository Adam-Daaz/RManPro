"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const { listInvoices, retrySubmission, getQr } = require("../controllers/invoices");

const router = express.Router();

router.get(
  "/",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier"),
  async (req, res) => {
    await listInvoices(req, res);
  }
);

router.get(
  "/:id/qr",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier"),
  async (req, res) => {
    await getQr(req, res);
  }
);

router.post(
  "/:id/retry",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  async (req, res) => {
    await retrySubmission(req, res);
  }
);

module.exports = router;
"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const { listInvoices, listReceiptDeliveries, retrySubmission, getQr, onboardCsid, onboardProductionCsid, generateCsrEndpoint, processDueSubmissions, zatcaStatus } = require("../controllers/invoices");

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

router.get(
  "/:id/deliveries",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier"),
  async (req, res) => {
    await listReceiptDeliveries(req, res);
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

router.get(
  "/zatca/status",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  async (req, res) => {
    await zatcaStatus(req, res);
  }
);

router.post(
  "/zatca/onboard",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  async (req, res) => {
    await onboardCsid(req, res);
  }
);

router.post(
  "/zatca/onboard/production",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  async (req, res) => {
    await onboardProductionCsid(req, res);
  }
);

router.post(
  "/zatca/csr",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  async (req, res) => {
    await generateCsrEndpoint(req, res);
  }
);

router.post(
  "/process-retries",
  authenticateToken,
  authorizeRoles("admin", "manager"),
  async (req, res) => {
    const result = await processDueSubmissions(Number(req.body?.limit) || 25);
    res.json(result);
  }
);

module.exports = router;
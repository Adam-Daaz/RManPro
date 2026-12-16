"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const {
  printHealth,
  createPrintJob,
  listPrintJobs,
  getPrintJob,
  updatePrintJob,
  retryPrintJob,
  listPrintRecovery,
  recoverPrintJobs,
} = require("../controllers/print");

const router = express.Router();

// POST /api/print/jobs - Create a new print job
// Auth: required (cashier/manager for kitchen, public for receipts)
router.post(
  "/jobs",
  authenticateToken,
  async (req, res) => {
    await createPrintJob(req, res);
  }
);

// GET /api/print/health - failed/stuck counts for the screens' banner
router.get(
  "/health",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier", "chef"),
  async (req, res) => {
    await printHealth(req, res);
  }
);

// GET /api/print/recovery - failed and stuck print jobs that can be recovered
router.get(
  "/recovery",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier", "chef"),
  async (req, res) => {
    await listPrintRecovery(req, res);
  }
);

// POST /api/print/recovery - requeue all failed and stuck print jobs
router.post(
  "/recovery",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier"),
  async (req, res) => {
    await recoverPrintJobs(req, res);
  }
);

// GET /api/print/jobs - List print jobs
// Auth: optional (kitchen staff needs to read, cashier needs all)
router.get(
  "/jobs",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier", "chef"),
  async (req, res) => {
    await listPrintJobs(req, res);
  }
);

// GET /api/print/jobs/:id - Get print job by ID
// Auth: optional
router.get(
  "/jobs/:id",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier", "chef"),
  async (req, res) => {
    await getPrintJob(req, res);
  }
);

// PATCH /api/print/jobs/:id - Update print job status
// Auth: required (manager)
router.patch(
  "/jobs/:id",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier"),
  async (req, res) => {
    await updatePrintJob(req, res);
  }
);

// POST /api/print/jobs/:id/retry - Retry a failed print job
// Auth: required (manager)
router.post(
  "/jobs/:id/retry",
  authenticateToken,
  authorizeRoles("admin", "manager", "cashier"),
  async (req, res) => {
    await retryPrintJob(req, res);
  }
);

module.exports = router;
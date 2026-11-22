"use strict";

const express = require("express");
const { authenticateToken, optionalAuth } = require("../middleware/auth");
const {
  createPrintJob,
  listPrintJobs,
  getPrintJob,
  updatePrintJob,
  retryPrintJob,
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

// GET /api/print/jobs - List print jobs
// Auth: optional (kitchen staff needs to read, cashier needs all)
router.get("/jobs", optionalAuth, async (req, res) => {
  await listPrintJobs(req, res);
});

// GET /api/print/jobs/:id - Get print job by ID
// Auth: optional
router.get("/jobs/:id", optionalAuth, async (req, res) => {
  await getPrintJob(req, res);
});

// PATCH /api/print/jobs/:id - Update print job status
// Auth: required (manager)
router.patch(
  "/jobs/:id",
  authenticateToken,
  async (req, res) => {
    await updatePrintJob(req, res);
  }
);

// POST /api/print/jobs/:id/retry - Retry a failed print job
// Auth: required (manager)
router.post(
  "/jobs/:id/retry",
  authenticateToken,
  async (req, res) => {
    await retryPrintJob(req, res);
  }
);

module.exports = router;
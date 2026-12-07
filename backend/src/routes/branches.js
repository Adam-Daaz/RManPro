"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const { listBranches, createBranch, updateBranch, getBranchSettings, updateBranchSettings } = require("../controllers/branches");

const router = express.Router();
const mgmt = authorizeRoles("admin", "manager");

// Reading the branch list is open to every signed-in staff role: the POS
// branch selector needs it for cashiers and waiters. The controller returns
// only active branches to non-management roles.
router.get("/", authenticateToken, async (req, res) => { await listBranches(req, res); });
router.post("/", authenticateToken, authorizeRoles("admin"), async (req, res) => { await createBranch(req, res); });
router.patch("/:id", authenticateToken, mgmt, async (req, res) => { await updateBranch(req, res); });

router.get("/:id/settings", authenticateToken, async (req, res) => { await getBranchSettings(req, res); });
router.patch("/:id/settings", authenticateToken, mgmt, async (req, res) => { await updateBranchSettings(req, res); });

module.exports = router;
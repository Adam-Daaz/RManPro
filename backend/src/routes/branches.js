"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const { listBranches, createBranch, updateBranch } = require("../controllers/branches");

const router = express.Router();
const mgmt = authorizeRoles("admin", "manager");

router.get("/", authenticateToken, mgmt, async (req, res) => { await listBranches(req, res); });
router.post("/", authenticateToken, authorizeRoles("admin"), async (req, res) => { await createBranch(req, res); });
router.patch("/:id", authenticateToken, mgmt, async (req, res) => { await updateBranch(req, res); });

module.exports = router;
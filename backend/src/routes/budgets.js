"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const { listBudgets, upsertBudget, deleteBudget, budgetVariance } = require("../controllers/budgets");

const router = express.Router();
const mgmt = authorizeRoles("admin", "manager");

router.get("/", authenticateToken, mgmt, async (req, res) => { await listBudgets(req, res); });
router.post("/", authenticateToken, mgmt, async (req, res) => { await upsertBudget(req, res); });
router.delete("/:id", authenticateToken, mgmt, async (req, res) => { await deleteBudget(req, res); });
router.get("/variance", authenticateToken, mgmt, async (req, res) => { await budgetVariance(req, res); });

module.exports = router;

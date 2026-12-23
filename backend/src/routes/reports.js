"use strict";

const express = require("express");
const { authenticateToken, authorizeRoles } = require("../middleware/auth");
const { kpis, sales, topItems, paymentBreakdown, hourly, orderTypes, reconciliation, byBranch, exportReport, menuEngineering, sla, kitchenPerformance, cancellations, recalls, ledger } = require("../controllers/reports");
const { dailyPl, branchesConsolidated, listDailyExpenses, createDailyExpense, deleteDailyExpense } = require("../controllers/daily-pl");
const { stockVariance } = require("../controllers/stock-variance");

const router = express.Router();

// Revenue, profit and payment mix are management data.
const mgmt = authorizeRoles("admin", "manager");

router.get("/kpis", authenticateToken, mgmt, async (req, res) => { await kpis(req, res); });
router.get("/sales", authenticateToken, mgmt, async (req, res) => { await sales(req, res); });
router.get("/top-items", authenticateToken, mgmt, async (req, res) => { await topItems(req, res); });
router.get("/payment-breakdown", authenticateToken, mgmt, async (req, res) => { await paymentBreakdown(req, res); });
router.get("/hourly", authenticateToken, mgmt, async (req, res) => { await hourly(req, res); });
router.get("/order-types", authenticateToken, mgmt, async (req, res) => { await orderTypes(req, res); });
router.get("/reconciliation", authenticateToken, mgmt, async (req, res) => { await reconciliation(req, res); });
router.get("/by-branch", authenticateToken, mgmt, async (req, res) => { await byBranch(req, res); });
router.get("/menu-engineering", authenticateToken, mgmt, async (req, res) => { await menuEngineering(req, res); });
router.get("/sla", authenticateToken, mgmt, async (req, res) => { await sla(req, res); });
router.get("/kitchen-performance", authenticateToken, mgmt, async (req, res) => { await kitchenPerformance(req, res); });
router.get("/cancellations", authenticateToken, mgmt, async (req, res) => { await cancellations(req, res); });
router.get("/recalls", authenticateToken, mgmt, async (req, res) => { await recalls(req, res); });
router.get("/ledger", authenticateToken, mgmt, async (req, res) => { await ledger(req, res); });
router.get("/daily-pl", authenticateToken, mgmt, async (req, res) => { await dailyPl(req, res); });
router.get("/branches", authenticateToken, mgmt, async (req, res) => { await branchesConsolidated(req, res); });
router.get("/stock-variance", authenticateToken, mgmt, async (req, res) => { await stockVariance(req, res); });
router.get("/daily-expenses", authenticateToken, mgmt, async (req, res) => { await listDailyExpenses(req, res); });
router.post("/daily-expenses", authenticateToken, mgmt, async (req, res) => { await createDailyExpense(req, res); });
router.delete("/daily-expenses/:id", authenticateToken, mgmt, async (req, res) => { await deleteDailyExpense(req, res); });
router.get("/export", authenticateToken, mgmt, async (req, res) => { await exportReport(req, res); });

module.exports = router;
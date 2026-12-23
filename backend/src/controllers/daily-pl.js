"use strict";

/**
 * Daily profit and loss (phase 5 of the URY plan).
 *
 * One day, one branch (optional):
 *   revenue  = order totals of the day, cancelled orders excluded
 *   COGS     = sold quantity × recipe material quantity × material unit cost
 *              The recipe gives the quantity per portion; inventory_lots gives
 *              the purchase price of that material at this branch. A material
 *              with no lot price falls back to inventory_items.unit_cost.
 *   expenses = rows of daily_expenses for the same day (electricity is one
 *              category, so the meter difference has its own line)
 *   net      = revenue - COGS - expenses
 *
 * Nothing is stored: the report is recomputed from the source rows.
 */

const { pool } = require("../db/pool");
const { handleError } = require("../lib/http-error");
const config = require("../config");
const { loadRecipeUsageByMenuItem } = require("./recipes");

const REPORT_TIME_ZONE = config.reportTimeZone;
const EXPENSE_CATEGORIES = [
  "electricity",
  "salaries",
  "rent",
  "utilities",
  "supplies",
  "maintenance",
  "other",
];

function todayInZone() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: REPORT_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function isIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function money(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function pct(part, whole) {
  return Number(whole) > 0 ? Math.round((Number(part) / Number(whole)) * 1000) / 10 : null;
}

async function resolveBranch(req, res) {
  const branchId = req.query.branch_id || req.body?.branch_id || null;
  if (!branchId) return { valid: true, branchId: null };
  const check = await pool.query(
    "SELECT 1 FROM branches WHERE id = $1 AND restaurant_id = $2",
    [branchId, req.restaurant_id]
  );
  if (check.rows.length === 0) {
    res.status(400).json({
      error: { code: "validation_error", message: "invalid branch for this restaurant" },
    });
    return { valid: false };
  }
  return { valid: true, branchId };
}

// Material price paid at this branch, weighted by received quantity. Lots carry
// the actual purchase cost, so a price change between batches shows up here.
async function lotCostsByMaterial(restaurantId, branchId) {
  const result = await pool.query(
    `SELECT inventory_item_id,
            SUM(received_qty * unit_cost) / NULLIF(SUM(received_qty), 0) AS unit_cost
       FROM inventory_lots
      WHERE restaurant_id = $1
        AND unit_cost IS NOT NULL
        AND ($2::uuid IS NULL OR branch_id = $2::uuid)
      GROUP BY inventory_item_id`,
    [restaurantId, branchId]
  );
  return new Map(result.rows.map((r) => [r.inventory_item_id, Number(r.unit_cost || 0)]));
}

// Fallback price when a material has no lot yet (opening stock, manual data).
async function materialFallbackCosts(restaurantId) {
  const result = await pool.query(
    `SELECT id,
            COALESCE(unit_cost, 0) / NULLIF(conversion_factor, 0)
              / NULLIF(COALESCE(yield_pct, 100) / 100.0, 0) AS unit_cost
       FROM inventory_items
      WHERE restaurant_id = $1`,
    [restaurantId]
  );
  return new Map(result.rows.map((r) => [r.id, Number(r.unit_cost || 0)]));
}

async function dailyPl(req, res) {
  const date = req.query.date || todayInZone();
  if (!isIsoDate(date)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid date" } });
  }
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;

  try {
    const salesRes = await pool.query(
      `SELECT
         (SELECT COALESCE(SUM(grand_total), 0) FROM orders
           WHERE restaurant_id = $1 AND status <> 'cancelled'
             AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date = $2::date
             AND ($3::uuid IS NULL OR branch_id = $3::uuid)) AS invoiced,
         (SELECT COUNT(*) FROM orders
           WHERE restaurant_id = $1 AND status <> 'cancelled'
             AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date = $2::date
             AND ($3::uuid IS NULL OR branch_id = $3::uuid))::int AS orders_count,
         (SELECT COALESCE(SUM(amount), 0) FROM payments
           WHERE restaurant_id = $1
             AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date = $2::date
             AND ($3::uuid IS NULL OR EXISTS (
               SELECT 1 FROM orders o WHERE o.id = payments.order_id AND o.branch_id = $3::uuid))) AS collected,
         (SELECT COALESCE(SUM(amount), 0) FROM refunds
           WHERE restaurant_id = $1 AND status = 'approved'
             AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date = $2::date
             AND ($3::uuid IS NULL OR EXISTS (
               SELECT 1 FROM orders o WHERE o.id = refunds.order_id AND o.branch_id = $3::uuid))) AS refunded`,
      [req.restaurant_id, date, branch.branchId]
    );
    const sales = salesRes.rows[0];
    const revenue = Number(sales.invoiced);

    const soldRes = await pool.query(
      `SELECT oi.menu_item_id, mi.name, SUM(oi.qty)::numeric AS qty
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         JOIN menu_items mi ON mi.id = oi.menu_item_id
        WHERE o.restaurant_id = $1 AND o.status <> 'cancelled'
          AND oi.status <> 'cancelled'
          AND (o.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date = $2::date
          AND ($3::uuid IS NULL OR o.branch_id = $3::uuid)
        GROUP BY oi.menu_item_id, mi.name`,
      [req.restaurant_id, date, branch.branchId]
    );

    const [usageByItem, lotCosts, fallbackCosts] = await Promise.all([
      loadRecipeUsageByMenuItem(req.restaurant_id),
      lotCostsByMaterial(req.restaurant_id, branch.branchId),
      materialFallbackCosts(req.restaurant_id),
    ]);

    const priceOf = (materialId) =>
      lotCosts.has(materialId) ? lotCosts.get(materialId) : fallbackCosts.get(materialId) || 0;

    let cogs = 0;
    let withRecipe = 0;
    const withoutRecipe = [];
    const materialTotals = new Map();
    for (const row of soldRes.rows) {
      const qty = Number(row.qty || 0);
      const usage = usageByItem.get(row.menu_item_id);
      if (!usage) {
        withoutRecipe.push({ id: row.menu_item_id, name: row.name, qty_sold: qty });
        continue;
      }
      withRecipe += 1;
      let itemCost = 0;
      for (const [materialId, perPortion] of usage) {
        const qtyUsed = Number(perPortion) * qty;
        const cost = qtyUsed * priceOf(materialId);
        itemCost += cost;
        materialTotals.set(materialId, (materialTotals.get(materialId) || 0) + cost);
      }
      cogs += itemCost;
    }

    const materialsRes = await pool.query(
      `SELECT id, name, unit FROM inventory_items WHERE restaurant_id = $1`,
      [req.restaurant_id]
    );
    const materialNames = new Map(materialsRes.rows.map((m) => [m.id, m]));
    const topMaterials = [...materialTotals.entries()]
      .map(([materialId, cost]) => ({
        id: materialId,
        name: materialNames.get(materialId)?.name || "—",
        unit: materialNames.get(materialId)?.unit || null,
        cost: money(cost),
      }))
      .sort((a, b) => b.cost - a.cost)
      .slice(0, 10);

    const expenseRes = await pool.query(
      `SELECT category, COALESCE(SUM(amount), 0) AS amount, COUNT(*)::int AS count
         FROM daily_expenses
        WHERE restaurant_id = $1 AND expense_date = $2::date
          AND ($3::uuid IS NULL OR branch_id = $3::uuid)
        GROUP BY category`,
      [req.restaurant_id, date, branch.branchId]
    );
    const byCategory = EXPENSE_CATEGORIES.map((category) => {
      const found = expenseRes.rows.find((r) => r.category === category);
      return { category, amount: money(found ? found.amount : 0), count: found ? found.count : 0 };
    }).filter((r) => r.count > 0);
    const expensesTotal = money(byCategory.reduce((sum, r) => sum + r.amount, 0));
    const electricity = money(byCategory.find((r) => r.category === "electricity")?.amount || 0);

    const grossProfit = money(revenue - cogs);
    const netProfit = money(grossProfit - expensesTotal);

    res.json({
      date,
      branch_id: branch.branchId,
      revenue: money(revenue),
      collected: money(sales.collected),
      refunded: money(sales.refunded),
      orders_count: sales.orders_count,
      cogs: money(cogs),
      gross_profit: grossProfit,
      gross_margin_pct: pct(grossProfit, revenue),
      expenses: {
        total: expensesTotal,
        electricity,
        by_category: byCategory,
      },
      net_profit: netProfit,
      net_margin_pct: pct(netProfit, revenue),
      items_with_recipe: withRecipe,
      items_without_recipe: withoutRecipe,
      top_materials: topMaterials,
    });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function listDailyExpenses(req, res) {
  const date = req.query.date || todayInZone();
  if (!isIsoDate(date)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid date" } });
  }
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  try {
    const result = await pool.query(
      `SELECT e.id, e.expense_date, e.category, e.amount, e.note, e.branch_id, b.name AS branch_name,
              e.created_at
         FROM daily_expenses e
         LEFT JOIN branches b ON b.id = e.branch_id
        WHERE e.restaurant_id = $1 AND e.expense_date = $2::date
          AND ($3::uuid IS NULL OR e.branch_id = $3::uuid)
        ORDER BY e.created_at DESC`,
      [req.restaurant_id, date, branch.branchId]
    );
    res.json({
      date,
      expenses: result.rows.map((r) => ({ ...r, amount: money(r.amount) })),
      total: money(result.rows.reduce((sum, r) => sum + Number(r.amount), 0)),
    });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function createDailyExpense(req, res) {
  const body = req.body || {};
  const date = body.date || body.expense_date || todayInZone();
  const category = String(body.category || "").toLowerCase();
  const amount = Number(body.amount);
  const note = body.note == null ? null : String(body.note).trim().slice(0, 200);
  if (!isIsoDate(date)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid date" } });
  }
  if (!EXPENSE_CATEGORIES.includes(category)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid category" } });
  }
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10000000) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid amount" } });
  }
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  try {
    const result = await pool.query(
      `INSERT INTO daily_expenses (restaurant_id, branch_id, expense_date, category, amount, note, created_by)
       VALUES ($1, $2, $3::date, $4, $5, $6, $7)
       RETURNING id, expense_date, category, amount, note, branch_id`,
      [req.restaurant_id, branch.branchId, date, category, amount, note, req.user?.sub || null]
    );
    res.status(201).json({ expense: { ...result.rows[0], amount: money(result.rows[0].amount) } });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function deleteDailyExpense(req, res) {
  try {
    const result = await pool.query(
      "DELETE FROM daily_expenses WHERE id = $1 AND restaurant_id = $2 RETURNING id",
      [req.params.id, req.restaurant_id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "expense not found" } });
    }
    res.json({ deleted: true });
  } catch (err) {
    handleError(res, err, req);
  }
}

module.exports = {
  dailyPl,
  listDailyExpenses,
  createDailyExpense,
  deleteDailyExpense,
  EXPENSE_CATEGORIES,
};

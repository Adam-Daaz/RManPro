"use strict";

const { handleError } = require("../lib/http-error");
const { pool } = require("../db/pool");
const config = require("../config");

async function listBudgets(req, res) {
  const restaurantId = req.restaurant_id;
  const { period, branch_id } = req.query;
  const params = [restaurantId];
  let q = `SELECT id, branch_id, period, category, amount, created_at, updated_at
             FROM budgets WHERE restaurant_id = $1`;
  if (period) { params.push(period); q += ` AND period = $${params.length}`; }
  if (branch_id) { params.push(branch_id); q += ` AND branch_id = $${params.length}`; }
  q += " ORDER BY period, category";
  try {
    const r = await pool.query(q, params);
    res.json({ budgets: r.rows });
  } catch (err) { handleError(res, err, req); }
}

async function upsertBudget(req, res) {
  const restaurantId = req.restaurant_id;
  const { branch_id, period, category, amount } = req.body || {};
  const allowed = new Set(["revenue", "food_cost", "labor", "overhead"]);
  if (!period || !category || typeof amount !== "number") {
    return res.status(400).json({ error: { code: "validation_error", message: "period, category, amount required" } });
  }
  if (!allowed.has(category)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid category" } });
  }
  try {
    const existing = await pool.query(
      `SELECT id FROM budgets WHERE restaurant_id = $1 AND period = $2 AND category = $3
         AND branch_id IS NOT DISTINCT FROM $4`,
      [restaurantId, period, category, branch_id || null]
    );
    let r;
    if (existing.rows.length > 0) {
      r = await pool.query(
        `UPDATE budgets SET amount = $1, updated_at = now()
           WHERE id = $2 AND restaurant_id = $3 RETURNING id, branch_id, period, category, amount`,
        [amount, existing.rows[0].id, restaurantId]
      );
    } else {
      r = await pool.query(
        `INSERT INTO budgets (restaurant_id, branch_id, period, category, amount)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, branch_id, period, category, amount`,
        [restaurantId, branch_id || null, period, category, amount]
      );
    }
    res.json({ budget: r.rows[0] });
  } catch (err) { handleError(res, err, req); }
}

async function deleteBudget(req, res) {
  const restaurantId = req.restaurant_id;
  const { id } = req.params;
  try {
    await pool.query("DELETE FROM budgets WHERE id = $1 AND restaurant_id = $2", [id, restaurantId]);
    res.json({ ok: true });
  } catch (err) { handleError(res, err, req); }
}

async function budgetVariance(req, res) {
  const restaurantId = req.restaurant_id;
  const period = req.query.period || new Date().toISOString().slice(0, 7);
  const branchId = req.query.branch_id || null;
  const branchFilter = branchId ? " AND o.branch_id = $3::uuid" : "";
  const params = [restaurantId, period];
  if (branchId) params.push(branchId);
  try {
    // Budgets for the period
    const bRes = await pool.query(
      `SELECT category, COALESCE(SUM(amount),0) AS amount
         FROM budgets WHERE restaurant_id = $1 AND period = $2
           AND (branch_id IS NULL OR branch_id = $3::uuid)
         GROUP BY category`,
      [restaurantId, period, branchId]
    );
    const budgetMap = {};
    for (const r of bRes.rows) budgetMap[r.category] = Number(r.amount);

    // Actuals
    const revRes = await pool.query(
      `SELECT COALESCE(SUM(o.grand_total),0) AS v
         FROM orders o
        WHERE o.restaurant_id = $1 AND o.status <> 'cancelled'
          AND to_char(o.created_at AT TIME ZONE '${config.reportTimeZone}', 'YYYY-MM') = $2${branchFilter}`,
      params
    );
    const revenueActual = Number(revRes.rows[0].v);

    const foodRes = await pool.query(
      `SELECT COALESCE(SUM(oi.qty * COALESCE(v.ingredient_cost, mi.cost, 0) * (1 + COALESCE(mi.waste_rate_pct,0)/100.0) + oi.qty * (COALESCE(mi.extra_labor,0)+COALESCE(mi.extra_overhead,0))),0) AS v
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         JOIN menu_items mi ON mi.id = oi.menu_item_id
         LEFT JOIN v_menu_item_cost v ON v.menu_item_id = mi.id
        WHERE o.restaurant_id = $1 AND o.status <> 'cancelled'
          AND to_char(o.created_at AT TIME ZONE '${config.reportTimeZone}', 'YYYY-MM') = $2${branchFilter}`,
      params
    );
    const foodActual = Number(foodRes.rows[0].v);

    const laborRes = await pool.query(
      `SELECT COALESCE(SUM(oi.qty * COALESCE(mi.extra_labor,0)),0) AS v
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
         JOIN menu_items mi ON mi.id = oi.menu_item_id
        WHERE o.restaurant_id = $1 AND o.status <> 'cancelled'
          AND to_char(o.created_at AT TIME ZONE '${config.reportTimeZone}', 'YYYY-MM') = $2${branchFilter}`,
      params
    );
    const laborActual = Number(laborRes.rows[0].v);

    const ohRes = await pool.query(
      `SELECT COALESCE(SUM(oi.qty * COALESCE(mi.extra_overhead,0)),0) AS v
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
         JOIN menu_items mi ON mi.id = oi.menu_item_id
        WHERE o.restaurant_id = $1 AND o.status <> 'cancelled'
          AND to_char(o.created_at AT TIME ZONE '${config.reportTimeZone}', 'YYYY-MM') = $2${branchFilter}`,
      params
    );
    const overheadActual = Number(ohRes.rows[0].v);

    const actuals = {
      revenue: revenueActual,
      food_cost: foodActual,
      labor: laborActual,
      overhead: overheadActual,
    };

    const categories = ["revenue", "food_cost", "labor", "overhead"];
    // Labor and overhead have no real spend records yet. Their actuals are the
    // per-dish extra costs from the recipe, so the UI must say so.
    const recipeBased = new Set(["labor", "overhead"]);
    const result = categories.map((c) => {
      const b = budgetMap[c] || 0;
      const a = actuals[c];
      return {
        category: c,
        budget: b,
        actual: Math.round(a * 100) / 100,
        variance: Math.round((b - a) * 100) / 100,
        variance_pct: b ? Math.round(((a - b) / b) * 10000) / 100 : null,
        actual_source: recipeBased.has(c) ? "recipe" : "orders",
      };
    });

    res.json({ period, branch_id: branchId, items: result });
  } catch (err) { handleError(res, err, req); }
}

module.exports = { listBudgets, upsertBudget, deleteBudget, budgetVariance };

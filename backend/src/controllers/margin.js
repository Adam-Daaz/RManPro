"use strict";

/**
 * Atlas phase 4 — margin guardrails.
 *
 * For every active menu item that has a target margin and a recipe, the real
 * margin is (price - portion cost) / price. The portion cost comes from the
 * recipe at the weighted lot price, the same numbers the P&L uses.
 *
 * Under target: one open alert with the suggested price that would hit the
 * target. Healthy again: the open alert is resolved. One open alert per item is
 * enforced by the partial unique index, so two checks cannot duplicate a row.
 */

const { pool } = require("../db/pool");
const { handleError } = require("../lib/http-error");
const { loadRecipeUsageByMenuItem } = require("./recipes");
const { lotCostsByMaterial, materialFallbackCosts } = require("./daily-pl");

function money(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function round2(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

// The lowest price that keeps the target margin, rounded up to 0.5.
function suggestedPrice(cost, targetPct) {
  if (targetPct >= 100) return null;
  const raw = cost / (1 - targetPct / 100);
  return Math.ceil(raw * 2) / 2;
}

/**
 * Recompute the margin of every watched item for one restaurant.
 * Returns counters so a manual run can tell the manager what it did.
 */
async function checkMargins(restaurantId) {
  const [itemsRes, usageByItem, lotCosts, fallbackCosts] = await Promise.all([
    pool.query(
      `SELECT id, name, price, target_margin_pct
         FROM menu_items
        WHERE restaurant_id = $1 AND is_active = TRUE
          AND target_margin_pct IS NOT NULL AND price > 0`,
      [restaurantId]
    ),
    loadRecipeUsageByMenuItem(restaurantId),
    lotCostsByMaterial(restaurantId, null),
    materialFallbackCosts(restaurantId),
  ]);

  const priceOf = (materialId) =>
    lotCosts.has(materialId) ? lotCosts.get(materialId) : fallbackCosts.get(materialId) || 0;

  let checked = 0;
  let opened = 0;
  let resolved = 0;
  let skipped = 0;

  for (const item of itemsRes.rows) {
    const usage = usageByItem.get(item.id);
    if (!usage) {
      skipped += 1;
      continue;
    }
    let cost = 0;
    for (const [materialId, perPortion] of usage) {
      cost += Number(perPortion) * priceOf(materialId);
    }
    const price = Number(item.price);
    if (!(price > 0)) {
      skipped += 1;
      continue;
    }
    checked += 1;
    const marginPct = Math.round(((price - cost) / price) * 10000) / 100;
    const targetPct = Number(item.target_margin_pct);

    if (marginPct < targetPct) {
      const suggested = suggestedPrice(cost, targetPct);
      if (suggested === null) {
        skipped += 1;
        continue;
      }
      const upsert = await pool.query(
        `INSERT INTO margin_alerts
           (restaurant_id, menu_item_id, price, cost, margin_pct, target_pct, suggested_price, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'open')
         ON CONFLICT (menu_item_id) WHERE status = 'open'
         DO UPDATE SET price = EXCLUDED.price, cost = EXCLUDED.cost,
                       margin_pct = EXCLUDED.margin_pct, target_pct = EXCLUDED.target_pct,
                       suggested_price = EXCLUDED.suggested_price, updated_at = now()
         RETURNING (xmax = 0) AS inserted`,
        [
          restaurantId,
          item.id,
          round2(price),
          Number(cost.toFixed(4)),
          marginPct,
          targetPct,
          suggested,
        ]
      );
      if (upsert.rows[0] && upsert.rows[0].inserted) opened += 1;
    } else {
      const cleared = await pool.query(
        `UPDATE margin_alerts
            SET status = 'resolved', resolved_at = now(), updated_at = now()
          WHERE menu_item_id = $1 AND restaurant_id = $2 AND status = 'open'
          RETURNING id`,
        [item.id, restaurantId]
      );
      resolved += cleared.rowCount;
    }
  }

  return { checked, opened, resolved, skipped };
}

async function runCheck(req, res) {
  try {
    const result = await checkMargins(req.restaurant_id);
    res.json(result);
  } catch (err) {
    handleError(res, err, req);
  }
}

async function listAlerts(req, res) {
  const status = String(req.query.status || "open").toLowerCase();
  if (!["open", "resolved", "all"].includes(status)) {
    return res
      .status(400)
      .json({ error: { code: "validation_error", message: "invalid status" } });
  }
  try {
    const result = await pool.query(
      `SELECT a.id, a.menu_item_id, mi.name AS item_name, a.price, a.cost,
              a.margin_pct, a.target_pct, a.suggested_price, a.status,
              a.created_at, a.resolved_at
         FROM margin_alerts a
         JOIN menu_items mi ON mi.id = a.menu_item_id
        WHERE a.restaurant_id = $1
          AND ($2 = 'all' OR a.status = $2)
        ORDER BY (a.margin_pct - a.target_pct) ASC, a.created_at DESC
        LIMIT 200`,
      [req.restaurant_id, status]
    );
    res.json({
      alerts: result.rows.map((r) => ({
        ...r,
        price: money(r.price),
        cost: money(r.cost),
        suggested_price: money(r.suggested_price),
        margin_pct: Number(r.margin_pct),
        target_pct: Number(r.target_pct),
      })),
    });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function resolveAlert(req, res) {
  const { id } = req.params;
  try {
    const result = await pool.query(
      `UPDATE margin_alerts
          SET status = 'resolved', resolved_at = now(), updated_at = now()
        WHERE id = $1 AND restaurant_id = $2 AND status = 'open'
        RETURNING id`,
      [id, req.restaurant_id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "alert not found" } });
    }
    res.json({ resolved: true });
  } catch (err) {
    handleError(res, err, req);
  }
}

module.exports = { checkMargins, runCheck, listAlerts, resolveAlert, suggestedPrice };

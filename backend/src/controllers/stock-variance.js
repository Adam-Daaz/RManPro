"use strict";

/**
 * Atlas phase 1 — stock variance (theoretical against actual use).
 *
 * The recipes say how much material should leave the store for the quantity we
 * sold. The stock count sheets say how much actually left:
 *
 *   actual use  = opening count + received lots - closing count
 *   variance    = actual use - theoretical use      (positive = missing stock)
 *
 * Both ends need a posted count sheet. An item with a missing end is reported as
 * not measured, never as zero, so a gap in the count never looks like a loss.
 * Nothing is stored: the report is recomputed from the source rows.
 */

const { pool } = require("../db/pool");
const { handleError } = require("../lib/http-error");
const config = require("../config");
const { loadRecipeUsageByMenuItem } = require("./recipes");

const REPORT_TIME_ZONE = config.reportTimeZone;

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

function addDays(isoDate, days) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function qty(value) {
  return Math.round(Number(value || 0) * 1000) / 1000;
}

function money(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function validRange(from, to) {
  return isIsoDate(from) && isIsoDate(to) && from <= to;
}

// Price paid per material: the weighted lot price, else the item's own cost.
async function materialPrices(restaurantId, branchId) {
  const [lots, items] = await Promise.all([
    pool.query(
      `SELECT inventory_item_id,
              SUM(received_qty * unit_cost) / NULLIF(SUM(received_qty), 0) AS unit_cost
         FROM inventory_lots
        WHERE restaurant_id = $1
          AND unit_cost IS NOT NULL
          AND ($2::uuid IS NULL OR branch_id = $2::uuid)
        GROUP BY inventory_item_id`,
      [restaurantId, branchId]
    ),
    pool.query(
      `SELECT id,
              COALESCE(unit_cost, 0) / NULLIF(conversion_factor, 0)
                / NULLIF(COALESCE(yield_pct, 100) / 100.0, 0) AS unit_cost
         FROM inventory_items
        WHERE restaurant_id = $1`,
      [restaurantId]
    ),
  ]);
  const fallback = new Map(items.rows.map((r) => [r.id, Number(r.unit_cost || 0)]));
  const map = new Map();
  for (const row of lots.rows) map.set(row.inventory_item_id, Number(row.unit_cost || 0));
  for (const [id, cost] of fallback) if (!map.has(id)) map.set(id, cost);
  return map;
}

// Latest posted count on or before one date, per branch and material. Summed
// across branches when the report covers all of them.
async function stockAt(restaurantId, branchId, date) {
  const result = await pool.query(
    `SELECT inventory_item_id, SUM(actual_quantity) AS quantity
       FROM (
         SELECT DISTINCT ON (c.branch_id, ci.inventory_item_id)
                ci.inventory_item_id, ci.actual_quantity
           FROM inventory_counts c
           JOIN inventory_count_items ci ON ci.count_id = c.id
          WHERE c.restaurant_id = $1
            AND c.status = 'posted'
            AND c.count_date <= $2::date
            AND ($3::uuid IS NULL OR c.branch_id = $3::uuid)
            AND ci.actual_quantity IS NOT NULL
          ORDER BY c.branch_id, ci.inventory_item_id, c.count_date DESC,
                   c.posted_at DESC NULLS LAST, c.created_at DESC
       ) latest
      GROUP BY inventory_item_id`,
    [restaurantId, date, branchId]
  );
  return new Map(result.rows.map((r) => [r.inventory_item_id, Number(r.quantity || 0)]));
}

async function computeStockVariance(restaurantId, branchId, from, to) {
  const [soldRes, receivedRes, opening, closing, prices, usageByItem, materialsRes] =
    await Promise.all([
      pool.query(
        `SELECT oi.menu_item_id, SUM(oi.qty)::numeric AS qty
           FROM order_items oi
           JOIN orders o ON o.id = oi.order_id
          WHERE o.restaurant_id = $1 AND o.status <> 'cancelled'
            AND oi.status <> 'cancelled'
            AND (o.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
            AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
          GROUP BY oi.menu_item_id`,
        [restaurantId, from, to, branchId]
      ),
      pool.query(
        `SELECT inventory_item_id, SUM(received_qty) AS quantity
           FROM inventory_lots
          WHERE restaurant_id = $1
            AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
            AND ($4::uuid IS NULL OR branch_id = $4::uuid)
          GROUP BY inventory_item_id`,
        [restaurantId, from, to, branchId]
      ),
      stockAt(restaurantId, branchId, from),
      stockAt(restaurantId, branchId, to),
      materialPrices(restaurantId, branchId),
      loadRecipeUsageByMenuItem(restaurantId),
      pool.query("SELECT id, name, unit FROM inventory_items WHERE restaurant_id = $1", [
        restaurantId,
      ]),
    ]);

  const theoretical = new Map();
  for (const row of soldRes.rows) {
    const usage = usageByItem.get(row.menu_item_id);
    if (!usage) continue;
    const sold = Number(row.qty || 0);
    for (const [materialId, perPortion] of usage) {
      theoretical.set(
        materialId,
        (theoretical.get(materialId) || 0) + Number(perPortion) * sold
      );
    }
  }

  const received = new Map(
    receivedRes.rows.map((r) => [r.inventory_item_id, Number(r.quantity || 0)])
  );
  const materials = new Map(materialsRes.rows.map((m) => [m.id, m]));

  const ids = new Set([
    ...theoretical.keys(),
    ...received.keys(),
    ...opening.keys(),
    ...closing.keys(),
  ]);

  const rows = [];
  for (const id of ids) {
    const material = materials.get(id);
    if (!material) continue;
    const opened = opening.has(id) ? opening.get(id) : null;
    const closed = closing.has(id) ? closing.get(id) : null;
    const receivedQty = received.get(id) || 0;
    const theoreticalQty = theoretical.get(id) || 0;
    const measured = opened !== null && closed !== null;
    const actualQty = measured ? opened + receivedQty - closed : null;
    const varianceQty = measured ? actualQty - theoreticalQty : null;
    const unitCost = prices.get(id) || 0;
    rows.push({
      inventory_item_id: id,
      item: material.name,
      unit: material.unit || null,
      opening: opened === null ? null : qty(opened),
      received: qty(receivedQty),
      theoretical: qty(theoreticalQty),
      closing: closed === null ? null : qty(closed),
      actual: actualQty === null ? null : qty(actualQty),
      variance_qty: varianceQty === null ? null : qty(varianceQty),
      unit_cost: money(unitCost),
      variance_value: varianceQty === null ? null : money(varianceQty * unitCost),
      measured,
    });
  }

  const order = (r) => (r.measured ? Math.abs(r.variance_value) : -1);
  rows.sort((a, b) => order(b) - order(a) || a.item.localeCompare(b.item));

  const measuredRows = rows.filter((r) => r.measured);
  const missingValue = measuredRows
    .filter((r) => r.variance_value > 0)
    .reduce((sum, r) => sum + r.variance_value, 0);
  const surplusValue = measuredRows
    .filter((r) => r.variance_value < 0)
    .reduce((sum, r) => sum + r.variance_value, 0);

  return {
    from,
    to,
    branch_id: branchId || null,
    rows,
    summary: {
      items: rows.length,
      measured_items: measuredRows.length,
      unmeasured_items: rows.length - measuredRows.length,
      variance_value: money(measuredRows.reduce((sum, r) => sum + r.variance_value, 0)),
      missing_value: money(missingValue),
      surplus_value: money(surplusValue),
      theoretical_cost: money(
        measuredRows.reduce((sum, r) => sum + r.theoretical * r.unit_cost, 0)
      ),
    },
  };
}

async function stockVariance(req, res) {
  const branchId = req.query.branch_id || null;
  const to = req.query.to || todayInZone();
  const from = req.query.from || addDays(to, -6);
  if (!validRange(from, to)) {
    return res
      .status(400)
      .json({ error: { code: "validation_error", message: "invalid date range" } });
  }
  try {
    if (branchId) {
      const check = await pool.query(
        "SELECT 1 FROM branches WHERE id = $1 AND restaurant_id = $2",
        [branchId, req.restaurant_id]
      );
      if (check.rows.length === 0) {
        return res
          .status(400)
          .json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
      }
    }
    const report = await computeStockVariance(req.restaurant_id, branchId, from, to);
    res.json(report);
  } catch (err) {
    handleError(res, err, req);
  }
}

module.exports = { stockVariance, computeStockVariance, todayInZone, isIsoDate, addDays };

"use strict";

/**
 * Atlas phase 5 — prep-time estimate.
 *
 * The kitchen already records the real seconds a line took from `preparing_at`
 * to `ready_at` in `order_items.prep_seconds`. The average of those seconds per
 * menu item over the last N days is the estimate shown to the guest and to the
 * line: "about 12 minutes". No new table and no stored estimate, so the number
 * follows the kitchen by itself.
 *
 * A line that has never been cooked has no estimate. The caller shows nothing
 * for it instead of a made-up time.
 */

const { pool } = require("../db/pool");
const { handleError } = require("../lib/http-error");

const DEFAULT_DAYS = 30;
const MIN_DAYS = 1;
const MAX_DAYS = 180;

function clampDays(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_DAYS;
  return Math.min(MAX_DAYS, Math.max(MIN_DAYS, Math.round(n)));
}

/**
 * Map of menu item id -> { avg_seconds, prep_minutes, samples }.
 * Restaurant-wide: the same dish takes the same time at every branch.
 */
async function prepEstimatesByItem(restaurantId, days = DEFAULT_DAYS) {
  const result = await pool.query(
    `SELECT oi.menu_item_id,
            AVG(oi.prep_seconds)::numeric AS avg_seconds,
            COUNT(*)::int AS samples
       FROM order_items oi
      WHERE oi.restaurant_id = $1
        AND oi.menu_item_id IS NOT NULL
        AND oi.prep_seconds IS NOT NULL
        AND oi.ready_at >= now() - ($2 || ' days')::interval
      GROUP BY oi.menu_item_id`,
    [restaurantId, String(clampDays(days))]
  );
  const map = new Map();
  for (const row of result.rows) {
    const seconds = Number(row.avg_seconds || 0);
    map.set(row.menu_item_id, {
      avg_seconds: Math.round(seconds),
      // A dish that took 20 seconds still reads as one minute, not zero.
      prep_minutes: Math.max(1, Math.round(seconds / 60)),
      samples: row.samples,
    });
  }
  return map;
}

/**
 * GET /api/menu/prep-estimates?days=30
 * Any line role reads it: the KDS and the POS show the same number.
 */
async function prepEstimates(req, res) {
  try {
    const days = clampDays(req.query.days);
    const map = await prepEstimatesByItem(req.restaurant_id, days);
    res.json({
      days,
      items: [...map.entries()].map(([menuItemId, entry]) => ({
        menu_item_id: menuItemId,
        ...entry,
      })),
    });
  } catch (err) {
    handleError(res, err, req);
  }
}

module.exports = { prepEstimates, prepEstimatesByItem, clampDays };

"use strict";

/**
 * Resolve which drawer (shift) a payment belongs to.
 *
 * Money must land in the shift that is open when it is taken, not the shift
 * the order was created in: an order can stay open across a shift change, and
 * attributing its cash to yesterday's drawer leaves today's drawer short.
 *
 * Falls back to the order's own shift (or null) when the caller has no open
 * shift, so a manager taking payment without opening a drawer still records
 * the payment instead of failing.
 */
async function resolveShiftId(db, restaurantId, userId, fallbackShiftId) {
  if (userId) {
    const own = await db.query(
      `SELECT id FROM shifts
        WHERE restaurant_id = $1 AND staff_id = $2 AND status = 'open'
        ORDER BY opened_at DESC LIMIT 1`,
      [restaurantId, userId]
    );
    if (own.rows.length > 0) return own.rows[0].id;
  }
  return fallbackShiftId || null;
}

module.exports = { resolveShiftId };

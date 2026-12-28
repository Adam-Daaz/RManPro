"use strict";

// Two owner emails that need no manual action:
//   * a kitchen order that sits too long;
//   * one summary at the end of the day.
// Both are best-effort. The workers log a failure and try again on the next
// round; nothing here may touch an order or a payment.

const { pool } = require("../db/pool");
const { systemPool } = require("../db/system-pool");
const { runWithTenant } = require("../db/tenant-context");
const { sendEmail } = require("./email");

const DEFAULT_OVERDUE_MINUTES = 20;

function money(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(2) : "0.00";
}

function alertConfig(settings) {
  return (settings && settings.alerts) || {};
}

function canMail(settings) {
  const alerts = alertConfig(settings);
  return Boolean(alerts.email) && alerts.enabled !== false && Boolean((settings.smtp || {}).host);
}

/**
 * Email the owner about orders stuck in the kitchen.
 * Returns the number of orders reported.
 */
async function notifyOverdueOrders() {
  // Scheduler path: the overdue sweep crosses tenants. The per-restaurant
  // flag update below runs on the normal pool inside that tenant's context.
  const result = await systemPool.query(
    `SELECT o.id, o.restaurant_id, o.created_at, o.order_type, o.grand_total,
            w.unit_name, w.warning_minutes,
            r.name AS restaurant_name, r.settings
       FROM orders o
       JOIN restaurants r ON r.id = o.restaurant_id
       -- The strictest warning time among the units on this order. No extra
       -- table: the unit is already frozen on each order line.
       LEFT JOIN LATERAL (
            SELECT pu.name AS unit_name, pu.warning_minutes
              FROM order_items oi
              JOIN production_units pu ON pu.id = oi.production_unit_id
             WHERE oi.order_id = o.id
               AND oi.status <> 'cancelled'
               AND pu.warning_minutes IS NOT NULL
             ORDER BY pu.warning_minutes
             LIMIT 1
       ) w ON TRUE
      WHERE o.status IN ('pending', 'confirmed', 'preparing')
        AND o.overdue_notified_at IS NULL
        AND o.created_at < now() - interval '1 minute'
      ORDER BY o.created_at ASC
      LIMIT 200`
  );

  const now = Date.now();
  const groups = new Map();
  for (const order of result.rows) {
    const settings = order.settings || {};
    if (!canMail(settings)) continue;
    const alerts = alertConfig(settings);
    if (alerts.overdue === false) continue;
    const restaurantLimit = Number(alerts.overdue_minutes) || DEFAULT_OVERDUE_MINUTES;
    // A unit can warn sooner than the restaurant limit, never later.
    const unitLimit = Number(order.warning_minutes) || null;
    const limit = unitLimit ? Math.min(unitLimit, restaurantLimit) : restaurantLimit;
    const ageMinutes = Math.floor((now - new Date(order.created_at).getTime()) / 60000);
    if (ageMinutes < limit) continue;
    if (!groups.has(order.restaurant_id)) {
      groups.set(order.restaurant_id, { settings, name: order.restaurant_name, orders: [] });
    }
    groups.get(order.restaurant_id).orders.push({ ...order, ageMinutes });
  }

  let sent = 0;
  for (const group of groups.values()) {
    const lines = group.orders.map(
      (order) =>
        `- ${String(order.id).slice(0, 8)} · ${order.order_type} · ${money(order.grand_total)} · ` +
        `منتظر ${order.ageMinutes} دقيقة` +
        (order.unit_name && order.warning_minutes ? ` (${order.unit_name})` : "")
    );
    const mail = await sendEmail(group.settings.smtp, {
      to: alertConfig(group.settings).email,
      subject: `طلبات متأخرة في المطبخ (${group.orders.length}) — ${group.name || "RMan"}`,
      text:
        "طلبات ما زالت في المطبخ بعد المدة المحددة:\n\n" +
        lines.join("\n") +
        "\n\nافتح شاشة المطبخ للمتابعة.\n",
    });
    if (mail && mail.ok) {
      sent += group.orders.length;
      const restaurantId = group.orders[0].restaurant_id;
      await runWithTenant(restaurantId, () =>
        pool.query(
          "UPDATE orders SET overdue_notified_at = now() WHERE id = ANY($1::uuid[]) AND restaurant_id = $2",
          [group.orders.map((order) => order.id), restaurantId]
        )
      );
    }
  }
  return sent;
}

/** Compose and send today's summary for one restaurant. */
async function sendDailySummary(restaurantId, settings) {
  const [sales, methods, shifts, lowStock, week, topItem] = await Promise.all([
    pool.query(
      `SELECT count(*)::int AS orders, COALESCE(SUM(grand_total), 0) AS total
         FROM orders
        WHERE restaurant_id = $1 AND status = 'paid'
          AND created_at >= date_trunc('day', now())`,
      [restaurantId]
    ),
    pool.query(
      `SELECT p.method, COALESCE(SUM(p.amount), 0) AS total
         FROM payments p
        WHERE p.restaurant_id = $1 AND p.created_at >= date_trunc('day', now())
        GROUP BY p.method ORDER BY p.method`,
      [restaurantId]
    ),
    pool.query(
      `SELECT count(*)::int AS shifts, COALESCE(SUM(difference), 0) AS difference,
              count(*) FILTER (WHERE COALESCE(difference, 0) <> 0
                AND (difference_note IS NULL OR TRIM(difference_note) = ''))::int AS needs_review,
              COALESCE(MAX(ABS(difference)), 0) AS top_difference
         FROM shifts
        WHERE restaurant_id = $1 AND closed_at >= date_trunc('day', now())`,
      [restaurantId]
    ),
    pool.query(
      `SELECT count(*)::int AS items
         FROM inventory_items
        WHERE restaurant_id = $1 AND is_active = TRUE AND quantity <= min_quantity`,
      [restaurantId]
    ),
    // Last seven days next to the seven before them, so the owner sees the
    // direction of the business, not one flat number.
    pool.query(
      `SELECT COALESCE(SUM(grand_total) FILTER (WHERE created_at >= now() - interval '7 days'), 0) AS this_week,
              count(*) FILTER (WHERE created_at >= now() - interval '7 days')::int AS this_week_orders,
              COALESCE(SUM(grand_total) FILTER (WHERE created_at < now() - interval '7 days'
                             AND created_at >= now() - interval '14 days'), 0) AS last_week
         FROM orders
        WHERE restaurant_id = $1 AND status = 'paid'`,
      [restaurantId]
    ),
    pool.query(
      `SELECT mi.name, COALESCE(SUM(oi.qty), 0)::int AS qty
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         JOIN menu_items mi ON mi.id = oi.menu_item_id
        WHERE o.restaurant_id = $1 AND o.status = 'paid'
          AND o.created_at >= now() - interval '7 days'
        GROUP BY mi.name
        ORDER BY COALESCE(SUM(oi.line_total), 0) DESC
        LIMIT 1`,
      [restaurantId]
    ),
  ]);

  const total = Number(sales.rows[0].total);
  const methodLines = methods.rows.map((row) => `- ${row.method}: ${money(row.total)}`);
  const shiftRow = shifts.rows[0];
  const weekRow = week.rows[0];
  const thisWeek = Number(weekRow.this_week);
  const lastWeek = Number(weekRow.last_week);
  const change =
    lastWeek > 0
      ? `${(((thisWeek - lastWeek) / lastWeek) * 100).toFixed(0)}%`
      : "لا مقارنة (لا مبيعات في الأسبوع السابق)";
  const best = topItem.rows[0];
  const weekLines = [
    "مقارنة آخر 7 أيام:",
    `- المبيعات: ${money(thisWeek)} من ${weekRow.this_week_orders} طلب`,
    `- الأسبوع السابق: ${money(lastWeek)}`,
    `- التغير: ${change}`,
    `- الأكثر مبيعاً: ${best ? `${best.name} (${best.qty})` : "لا مبيعات"}`,
  ].join("\n");
  const text =
    "ملخص اليوم — RMan\n\n" +
    `الطلبات المدفوعة: ${sales.rows[0].orders}\n` +
    `إجمالي المبيعات: ${money(total)}\n\n` +
    "طرق الدفع:\n" +
    (methodLines.length ? methodLines.join("\n") : "- لا مدفوعات بعد") +
    "\n\n" +
    `الورديات المغلقة: ${shiftRow.shifts}\n` +
    `مجموع فروقات الصندوق: ${money(shiftRow.difference)}\n` +
    `ورديات تحتاج مراجعة: ${shiftRow.needs_review}\n` +
    `أعلى فرق: ${money(shiftRow.top_difference)}\n` +
    `أصناف عند حد النقص: ${lowStock.rows[0].items}\n\n` +
    weekLines +
    "\n";

  const mail = await sendEmail(settings.smtp, {
    to: alertConfig(settings).email,
    subject: `ملخص يوم ${new Date().toISOString().slice(0, 10)} — RMan`,
    text,
  });
  return Boolean(mail && mail.ok);
}

/**
 * Send the daily summary once per restaurant on the chosen hour.
 * Runs often. A row in ops_mail_log is claimed before the send, so a restart
 * or a second worker cannot mail the same day twice. A failed send releases
 * the claim, so the next round can try again.
 */
async function sendDailySummaries(now = new Date()) {
  // Scheduler path: list restaurants with the system pool, then run each
  // summary on the normal pool inside that restaurant's context.
  const result = await systemPool.query("SELECT id, name, settings FROM restaurants");
  let sent = 0;
  const day = now.toISOString().slice(0, 10);
  for (const restaurant of result.rows) {
    const settings = restaurant.settings || {};
    const alerts = alertConfig(settings);
    if (!alerts.daily_summary || !canMail(settings)) continue;
    const hour = alerts.summary_hour === undefined ? 22 : Number(alerts.summary_hour);
    if (Number.isNaN(hour) || now.getHours() !== hour) continue;

    sent += await runWithTenant(restaurant.id, async () => {
      const claim = await pool.query(
        `INSERT INTO ops_mail_log (restaurant_id, kind, day)
         VALUES ($1, 'daily_summary', $2)
         ON CONFLICT DO NOTHING
         RETURNING sent_at`,
        [restaurant.id, day]
      );
      if (claim.rowCount === 0) return 0;

      let ok = false;
      try {
        ok = await sendDailySummary(restaurant.id, settings);
      } catch (err) {
        if (typeof console !== "undefined") {
          console.warn(`daily summary failed: ${err.message}`);
        }
      }
      if (ok) return 1;
      await pool.query(
        "DELETE FROM ops_mail_log WHERE restaurant_id = $1 AND kind = 'daily_summary' AND day = $2",
        [restaurant.id, day]
      );
      return 0;
    });
  }
  return sent;
}

/**
 * Email the owner the closing figures of one shift.
 * Called after the close is committed, so a mail problem can never leave a
 * drawer open in the books. Returns true when a mail left the server.
 */
async function notifyShiftClosed(restaurantId, shift) {
  return runWithTenant(restaurantId, () => notifyShiftClosedForRestaurant(restaurantId, shift));
}

async function notifyShiftClosedForRestaurant(restaurantId, shift) {
  try {
    const result = await pool.query("SELECT name, settings FROM restaurants WHERE id = $1", [
      restaurantId,
    ]);
    const row = result.rows[0];
    if (!row) return false;
    const settings = row.settings || {};
    const alerts = alertConfig(settings);
    if (!canMail(settings)) return false;
    if (alerts.shift_summary === false) return false;
    if (!shift || !shift.id) return false;

    const staff = await pool.query(
      "SELECT name FROM staff WHERE id = $1 AND restaurant_id = $2",
      [shift.staff_id, restaurantId]
    );
    const difference = Number(shift.difference || 0);
    const text =
      "إغلاق وردية — RMan\n\n" +
      `الكاشير: ${(staff.rows[0] && staff.rows[0].name) || "-"}\n` +
      `الافتتاحي: ${money(shift.opening_cash)}\n` +
      `المتوقع: ${money(shift.expected_cash)}\n` +
      `المعدود: ${money(shift.counted_cash)}\n` +
      `الفرق: ${money(difference)}${difference === 0 ? "" : " (يحتاج مراجعة)"}\n` +
      `ملاحظة الفرق: ${shift.difference_note || "لا يوجد"}\n` +
      `وقت الإغلاق: ${new Date(shift.closed_at || Date.now()).toISOString()}\n`;

    const mail = await sendEmail(settings.smtp, {
      to: alerts.email,
      subject:
        difference === 0
          ? `إغلاق وردية بلا فرق — ${row.name || "RMan"}`
          : `إغلاق وردية بفرق ${money(difference)} — ${row.name || "RMan"}`,
      text,
    });
    return Boolean(mail && mail.ok);
  } catch (err) {
    if (typeof console !== "undefined") {
      console.warn(`shift close email failed: ${err.message}`);
    }
    return false;
  }
}

module.exports = { notifyOverdueOrders, sendDailySummaries, sendDailySummary, notifyShiftClosed };

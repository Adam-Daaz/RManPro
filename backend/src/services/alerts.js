"use strict";

// Owner alerts by email.
//
// A low-stock alert is only useful if it reaches the owner before the kitchen
// runs out. The email is sent after the sale is already committed, and every
// failure is swallowed: a mail server problem must never roll back a payment.
//
// One item is reported at most once per THROTTLE_MS. Without the throttle, a
// busy item below its minimum would send an email with every order.

const { pool } = require("../db/pool");
const { runWithTenant } = require("../db/tenant-context");
const { sendEmail } = require("./email");

const THROTTLE_MS = 6 * 60 * 60 * 1000;
const lastSentAt = new Map();

function log(level, message) {
  if (level === "warn" && typeof console !== "undefined") console.warn(message);
}

async function readSettings(restaurantId) {
  return runWithTenant(restaurantId, async () => {
    const result = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [
      restaurantId,
    ]);
    return (result.rows[0] && result.rows[0].settings) || {};
  });
}

function alertText(items) {
  const lines = items.map(
    (item) =>
      `- ${item.name}: ${Number(item.current_stock).toFixed(2)} ${item.unit || ""} ` +
      `(الحد الأدنى ${Number(item.minimum_stock).toFixed(2)})`
  );
  return (
    "تنبيه من RMan: الأصناف التالية وصلت إلى حد النقص.\n\n" +
    lines.join("\n") +
    "\n\nافتح صفحة المخزون لإعادة الطلب.\n"
  );
}

/**
 * Email the owner about low-stock items.
 * Returns { sent, skipped, reason? } and never throws.
 */
async function notifyLowStock(restaurantId, items) {
  return runWithTenant(restaurantId, async () => {
    try {
    const list = (items || []).filter((item) => item && item.id);
    if (list.length === 0) return { sent: false, skipped: true, reason: "no items" };

    const settings = await readSettings(restaurantId);
    const alerts = settings.alerts || {};
    if (alerts.enabled === false || !alerts.email) {
      return { sent: false, skipped: true, reason: "alerts not configured" };
    }
    // The low-stock switch is independent: the owner may keep the address on
    // file for other mail and still stop these emails.
    if (alerts.low_stock === false) {
      return { sent: false, skipped: true, reason: "low-stock alerts are off" };
    }
    const smtp = settings.smtp || {};
    if (!smtp.host) return { sent: false, skipped: true, reason: "smtp not configured" };

    const now = Date.now();
    const due = list.filter((item) => {
      const sent = lastSentAt.get(`${restaurantId}:${item.id}`);
      return !sent || now - sent > THROTTLE_MS;
    });
    if (due.length === 0) return { sent: false, skipped: true, reason: "throttled" };

    const result = await sendEmail(smtp, {
      to: alerts.email,
      subject: `تنبيه نقص مخزون (${due.length}) — RMan`,
      text: alertText(due),
    });
    if (result && result.ok) {
      due.forEach((item) => lastSentAt.set(`${restaurantId}:${item.id}`, now));
      // The alert log is the shared cooldown with the manager-alert sweep, and
      // the in-memory map is lost on restart. A failed log write is harmless.
      await pool
        .query(
          `INSERT INTO alert_log (restaurant_id, kind, subject_key, channel)
           SELECT $1, 'low_stock', key, 'mail' FROM unnest($2::text[]) AS key`,
          [restaurantId, due.map((item) => item.id)]
        )
        .catch(() => {});
      return { sent: true, count: due.length };
    }
    return { sent: false, skipped: true, reason: "smtp failed" };
  } catch (err) {
    log("warn", `low-stock alert failed: ${err.message}`);
    return { sent: false, error: err.message };
  }
  });
}

/** Send one test email to the configured address. Throws on a real failure. */
async function sendTestAlert(restaurantId) {
  const settings = await readSettings(restaurantId);
  const alerts = settings.alerts || {};
  if (!alerts.email) throw new Error("alert email is not set");
  const result = await sendEmail(settings.smtp || {}, {
    to: alerts.email,
    subject: "رسالة تجربة — تنبيهات RMan",
    text: "هذه رسالة تجربة. ستصلك تنبيهات نقص المخزون على هذا العنوان.",
  });
  if (!result || result.ok !== true) {
    throw new Error((result && result.reason) || "smtp not configured");
  }
  return result;
}

function resetThrottle() {
  lastSentAt.clear();
}

module.exports = { notifyLowStock, sendTestAlert, resetThrottle };

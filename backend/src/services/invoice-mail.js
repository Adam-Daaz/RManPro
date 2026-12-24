"use strict";

// Email the tax invoice of one order to a customer address.
// The body carries the same figures the A4 sheet shows, plus a link the
// customer can open to print the paper copy.

const { pool } = require("../db/pool");
const { runWithTenant } = require("../db/tenant-context");
const { sendEmail } = require("./email");

function money(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(2) : "0.00";
}

async function emailInvoice(restaurantId, orderId, to, origin) {
  return runWithTenant(restaurantId, async () => {
    const restaurant = await pool.query("SELECT name, settings FROM restaurants WHERE id = $1", [
    restaurantId,
  ]);
  if (restaurant.rows.length === 0) throw new Error("restaurant not found");
  const settings = restaurant.rows[0].settings || {};
  if (!(settings.smtp || {}).host) throw new Error("smtp not configured");

  const order = await pool.query(
    `SELECT id, invoice_number, issued_at, grand_total, subtotal, tax_amount, discount_total
       FROM orders WHERE id = $1 AND restaurant_id = $2`,
    [orderId, restaurantId]
  );
  if (order.rows.length === 0) throw new Error("order not found");
  const row = order.rows[0];
  if (!row.invoice_number) throw new Error("invoice not issued yet");

  const items = await pool.query(
    `SELECT name_snapshot, qty, unit_price, line_total
       FROM order_items WHERE order_id = $1 AND restaurant_id = $2 ORDER BY name_snapshot`,
    [orderId, restaurantId]
  );

  const lines = items.rows.map(
    (item) =>
      `- ${item.name_snapshot} × ${item.qty} = ${money(item.line_total)} (${money(item.unit_price)})`
  );
  const link = `${origin}/print-a4.html?order=${orderId}`;
  const text =
    `فاتورة ${row.invoice_number}\n` +
    `${restaurant.rows[0].name}\n\n` +
    `التاريخ: ${String(row.issued_at || "").slice(0, 16).replace("T", " ")}\n\n` +
    lines.join("\n") +
    "\n\n" +
    `المجموع الفرعي: ${money(row.subtotal)}\n` +
    `الضريبة: ${money(row.tax_amount)}\n` +
    `الإجمالي: ${money(row.grand_total)}\n\n` +
    `نسخة للطباعة: ${link}\n`;

  const result = await sendEmail(settings.smtp, {
    to,
    subject: `فاتورة ${row.invoice_number} — ${restaurant.rows[0].name}`,
    text,
  });
  if (!result || result.ok !== true) {
    throw new Error((result && result.reason) || "email not sent");
  }
    return { ok: true, invoice_number: row.invoice_number };
  });
}

module.exports = { emailInvoice };

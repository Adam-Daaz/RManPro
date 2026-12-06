"use strict";

const { pool } = require("../db/pool");

/**
 * E-receipt delivery (item 13). Provider is selected by RECEIPT_PROVIDER:
 *   - "console" (default): log only, no network.
 *   - "webhook": POST JSON to RECEIPT_WEBHOOK_URL.
 * Never blocks invoice issuance; callers fire-and-forget.
 */
async function sendReceipt({ invoice, order, restaurantId }) {
  const provider = (process.env.RECEIPT_PROVIDER || "console").toLowerCase();
  const payload = {
    invoice_number: invoice.invoice_number,
    invoice_uuid: invoice.invoice_uuid,
    invoice_hash: invoice.invoice_hash,
    qr_payload: invoice.qr_payload,
    order_id: order.id,
    restaurant_id: restaurantId,
    total: order.grand_total,
  };

  if (provider === "webhook" && process.env.RECEIPT_WEBHOOK_URL) {
    const res = await fetch(process.env.RECEIPT_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`receipt webhook failed: ${res.status}`);
    return { provider, status: "sent" };
  }

  // mock/console provider
  // eslint-disable-next-line no-console
  console.log("e-receipt (mock):", JSON.stringify(payload));
  return { provider: "console", status: "mocked" };
}

module.exports = { sendReceipt };
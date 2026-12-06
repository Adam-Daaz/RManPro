"use strict";

/**
 * E-receipt delivery (item 13). Provider is selected by RECEIPT_PROVIDER:
 *   - "console" (default): log only, no network.
 *   - "webhook": POST JSON to RECEIPT_WEBHOOK_URL.
 * Never blocks invoice issuance; callers fire-and-forget.
 *
 * Hardening:
 *   - The webhook request is bounded by a timeout so a slow/dead
 *     endpoint cannot keep the (fire-and-forget) promise alive forever.
 *   - If "webhook" is selected without a URL, fall back to the console
 *     provider instead of silently doing nothing.
 */
const WEBHOOK_TIMEOUT_MS = Number(process.env.RECEIPT_TIMEOUT_MS) || 5000;

async function sendReceipt({ invoice, order, restaurantId }) {
  const requested = (process.env.RECEIPT_PROVIDER || "console").toLowerCase();
  const provider =
    requested === "webhook" && process.env.RECEIPT_WEBHOOK_URL
      ? "webhook"
      : "console";

  if (requested === "webhook" && !process.env.RECEIPT_WEBHOOK_URL) {
    console.warn("receipt provider 'webhook' selected but RECEIPT_WEBHOOK_URL is missing; falling back to console");
  }

  const payload = {
    invoice_number: invoice.invoice_number,
    invoice_uuid: invoice.invoice_uuid,
    invoice_hash: invoice.invoice_hash,
    qr_payload: invoice.qr_payload,
    order_id: order.id,
    restaurant_id: restaurantId,
    total: order.grand_total,
  };

  if (provider === "webhook") {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS);
    try {
      const res = await fetch(process.env.RECEIPT_WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`receipt webhook failed: ${res.status}`);
      return { provider, status: "sent" };
    } finally {
      clearTimeout(timer);
    }
  }

  // mock/console provider
  console.log("e-receipt (mock):", JSON.stringify(payload));
  return { provider: "console", status: "mocked" };
}

module.exports = { sendReceipt, WEBHOOK_TIMEOUT_MS };
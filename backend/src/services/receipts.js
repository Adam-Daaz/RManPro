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
const { pool } = require("../db/pool");

const WEBHOOK_TIMEOUT_MS = Number(process.env.RECEIPT_TIMEOUT_MS) || 5000;

// Which provider a delivery will actually use, after the missing-URL fallback.
function resolveProvider() {
  const requested = (process.env.RECEIPT_PROVIDER || "console").toLowerCase();
  const provider =
    requested === "webhook" && process.env.RECEIPT_WEBHOOK_URL
      ? "webhook"
      : "console";
  return { requested, provider };
}

async function sendReceipt({ invoice, order, restaurantId }) {
  const { requested, provider } = resolveProvider();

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

/**
 * Deliver one e-receipt and write the attempt to receipt_deliveries.
 * The caller issues the invoice regardless: a failure row is stored first, then
 * the delivery error is rethrown so the fire-and-forget caller can log it. Only
 * a failure to *record* the attempt is swallowed (and logged) here.
 */
async function deliverReceipt({ invoice, order, restaurantId }) {
  const orderId = order.id;
  const invoiceNumber = invoice.invoice_number || null;
  let result;
  try {
    result = await sendReceipt({ invoice, order, restaurantId });
  } catch (err) {
    const { provider } = resolveProvider();
    await recordReceiptDelivery({
      restaurantId,
      orderId,
      invoiceNumber,
      provider,
      status: "failed",
      lastError: err.message,
    });
    throw err;
  }

  await recordReceiptDelivery({
    restaurantId,
    orderId,
    invoiceNumber,
    provider: result.provider,
    status: result.status === "sent" ? "sent" : "mocked",
  });
  return result;
}

async function recordReceiptDelivery({ restaurantId, orderId, invoiceNumber, provider, status, lastError }) {
  try {
    await pool.query(
      `INSERT INTO receipt_deliveries
         (restaurant_id, order_id, invoice_number, provider, status, last_error, sent_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        restaurantId,
        orderId,
        invoiceNumber,
        provider,
        status,
        lastError ? String(lastError).slice(0, 500) : null,
        status === "sent" ? new Date() : null,
      ]
    );
  } catch (err) {
    // The receipt may already have reached the customer; a logging failure
    // must not turn into an issuance failure.
    console.error("could not record receipt delivery:", err.message);
  }
}

module.exports = { sendReceipt, deliverReceipt, resolveProvider, WEBHOOK_TIMEOUT_MS };
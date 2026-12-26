"use strict";

const crypto = require("node:crypto");
const { systemPool } = require("../db/system-pool");

// Scopes a tenant API key may carry. A key with any other scope is rejected
// at creation time, and each scope is checked when the key is used.
const ALLOWED_SCOPES = [
  "orders.read",
  "orders.write",
  "menu.read",
  "menu.write",
  "reports.read",
  "inventory.read",
  "inventory.write",
  "webhooks",
];

// How long the old webhook secret still verifies after a key rotation.
const PREVIOUS_SECRET_GRACE_MS = 24 * 60 * 60 * 1000;

function hashApiKey(key) {
  return crypto.createHash("sha256").update(key).digest("hex");
}

function generateApiKey() {
  return `rk_${crypto.randomBytes(24).toString("hex")}`;
}

function generateWebhookSecret() {
  return crypto.randomBytes(32).toString("hex");
}

function signWebhook(secret, payload) {
  const body = typeof payload === "string" ? payload : JSON.stringify(payload);
  return crypto.createHmac("sha256", secret).update(body).digest("hex");
}

/**
 * Verify a webhook signature. After a rotation the previous secret still
 * verifies until previous_secret_expires_at passes.
 */
function verifyWebhookSignature(row, payload, signature, now = new Date()) {
  if (!row || !row.webhook_secret || typeof signature !== "string") return false;
  const expected = signWebhook(row.webhook_secret, payload);
  const given = Buffer.from(signature);
  const target = Buffer.from(expected);
  if (given.length === target.length && crypto.timingSafeEqual(given, target)) return true;
  const graceUntil = row.previous_secret_expires_at ? new Date(row.previous_secret_expires_at) : null;
  if (row.previous_webhook_secret && graceUntil && graceUntil > now) {
    const previous = signWebhook(row.previous_webhook_secret, payload);
    const prevBuf = Buffer.from(previous);
    return given.length === prevBuf.length && crypto.timingSafeEqual(given, prevBuf);
  }
  return false;
}

/**
 * Validate a presented API key for a required scope.
 *
 * The key hash is looked up before the tenant is known (same cross-tenant path
 * as login), then every write filters by the key's own restaurant_id. A
 * successful check updates last_used_at.
 *
 * @returns {{ok: boolean, reason?: string, key?: {id: string, restaurant_id: string, scopes: string[]}}}
 */
async function verifyTenantApiKey(rawKey, { scope } = {}) {
  if (!rawKey) return { ok: false, reason: "not_found" };
  const { rows } = await systemPool.query(
    `SELECT id, restaurant_id, scopes, revoked_at, expires_at
       FROM tenant_api_keys
      WHERE key_hash = $1`,
    [hashApiKey(rawKey)]
  );
  const row = rows[0];
  if (!row) return { ok: false, reason: "not_found" };
  if (row.revoked_at) return { ok: false, reason: "revoked" };
  if (row.expires_at && new Date(row.expires_at) <= new Date()) {
    return { ok: false, reason: "expired" };
  }
  if (scope && !(row.scopes || []).includes(scope)) {
    return { ok: false, reason: "missing_scope" };
  }
  await systemPool.query(
    "UPDATE tenant_api_keys SET last_used_at = now() WHERE id = $1 AND restaurant_id = $2",
    [row.id, row.restaurant_id]
  );
  return {
    ok: true,
    key: { id: row.id, restaurant_id: row.restaurant_id, scopes: row.scopes || [] },
  };
}

module.exports = {
  ALLOWED_SCOPES,
  PREVIOUS_SECRET_GRACE_MS,
  hashApiKey,
  generateApiKey,
  generateWebhookSecret,
  signWebhook,
  verifyWebhookSignature,
  verifyTenantApiKey,
};

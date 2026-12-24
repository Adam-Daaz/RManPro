"use strict";

const crypto = require("node:crypto");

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

module.exports = { hashApiKey, generateApiKey, generateWebhookSecret, signWebhook };
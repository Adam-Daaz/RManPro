"use strict";

/**
 * Telegram channel for manager alerts.
 *
 * `sendMessage` never throws: it resolves to `{ ok, reason }` so the caller can
 * log the outcome and move on. The bot token may come from the per-restaurant
 * settings (`alerts.telegram_bot_token`) or from the `TELEGRAM_BOT_TOKEN`
 * environment variable.
 */

const DEFAULT_API_BASE = "https://api.telegram.org";

async function sendMessage(chatId, text, options = {}) {
  const token = (options.botToken || process.env.TELEGRAM_BOT_TOKEN || "").trim();
  const chat = String(chatId || "").trim();
  if (!token) return { ok: false, reason: "no_bot_token" };
  if (!chat) return { ok: false, reason: "no_chat_id" };

  const base = (options.apiBase || DEFAULT_API_BASE).replace(/\/+$/, "");
  let res;
  try {
    res = await fetch(`${base}/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text: String(text || "") }),
    });
  } catch (err) {
    return { ok: false, reason: err && err.message ? err.message : "network_error" };
  }

  let data = null;
  try {
    data = await res.json();
  } catch (_) {
    data = null;
  }
  if (res.ok && data && data.ok === true) {
    return { ok: true };
  }
  const reason =
    (data && (data.description || data.error_code)) ||
    `http_${res.status}`;
  return { ok: false, reason: String(reason) };
}

module.exports = { sendMessage };

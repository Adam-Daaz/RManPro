"use strict";

const { handleError } = require("../lib/http-error");

const { pool } = require("../db/pool");
const { encryptSecret } = require("../services/mfa");
const { smtpSettingsSchema } = require("../schemas/smtp-settings");
const { alertsSettingsSchema } = require("../schemas/alerts-settings");
const { sendTestAlert } = require("../services/alerts");

async function getSmtpSettings(req, res) {
  try {
    const result = await pool.query(
      "SELECT settings FROM restaurants WHERE id = $1",
      [req.restaurant_id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "restaurant not found" } });
    }
    const settings = result.rows[0].settings || {};
    const smtp = settings.smtp || {};
    // Never return the stored password; expose only whether one is set.
    const { password_encrypted, ...rest } = smtp;
    res.json({
      smtp: {
        ...rest,
        has_password: Boolean(password_encrypted),
      },
    });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function updateSmtpSettings(req, res) {
  const body = req.body || {};
  const raw = body.smtp && typeof body.smtp === "object" ? body.smtp : body;

  const parsed = smtpSettingsSchema.safeParse(raw);
  if (!parsed.success) {
    return res.status(400).json({
      error: {
        code: "validation_error",
        message: "invalid smtp settings",
        details: parsed.error.format(),
      },
    });
  }
  const smtp = parsed.data;

  try {
    const current = await pool.query(
      "SELECT settings FROM restaurants WHERE id = $1",
      [req.restaurant_id]
    );
    if (current.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "restaurant not found" } });
    }
    const settings = current.rows[0].settings || {};
    const existing = settings.smtp || {};

    const next = {
      host: smtp.host !== undefined ? smtp.host : existing.host || null,
      port: smtp.port !== undefined ? smtp.port : existing.port || null,
      secure: smtp.secure !== undefined ? smtp.secure : existing.secure || false,
      user: smtp.user !== undefined ? smtp.user : existing.user || null,
      from: smtp.from !== undefined ? smtp.from : existing.from || null,
      enabled: smtp.enabled !== undefined ? smtp.enabled : existing.enabled || false,
    };

    // Only overwrite the password when a new one is supplied, so the setup page
    // can be saved without re-entering it.
    if (smtp.password) {
      next.password_encrypted = encryptSecret(String(smtp.password));
    } else if (existing.password_encrypted) {
      next.password_encrypted = existing.password_encrypted;
    }

    settings.smtp = next;
    await pool.query(
      "UPDATE restaurants SET settings = $1::jsonb, updated_at = now() WHERE id = $2",
      [JSON.stringify(settings), req.restaurant_id]
    );

    const { password_encrypted, ...rest } = next;
    res.json({ smtp: { ...rest, has_password: Boolean(password_encrypted) } });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function getAlertSettings(req, res) {
  try {
    const result = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [
      req.restaurant_id,
    ]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "restaurant not found" } });
    }
    const alerts = (result.rows[0].settings || {}).alerts || {};
    res.json({
      alerts: {
        email: alerts.email || "",
        enabled: alerts.enabled !== false,
        low_stock: alerts.low_stock !== false,
        overdue: alerts.overdue !== false,
        overdue_minutes: Number(alerts.overdue_minutes) || 20,
        daily_summary: alerts.daily_summary === true,
        shift_summary: alerts.shift_summary !== false,
        summary_hour: alerts.summary_hour === undefined ? 22 : Number(alerts.summary_hour),
        cooldown_minutes: Number(alerts.cooldown_minutes) || 60,
        service_request: alerts.service_request !== false,
        service_request_minutes: Number(alerts.service_request_minutes) || 10,
        cash_short: alerts.cash_short !== false,
        cash_short_amount: Number(alerts.cash_short_amount) || 0,
        cash_short_pct: Number(alerts.cash_short_pct) || 0,
        margin: alerts.margin !== false,
        telegram_chat_id: alerts.telegram_chat_id || alerts.telegramChatId || "",
        telegram_bot_token: alerts.telegram_bot_token || alerts.telegramBotToken || "",
      },
    });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function updateAlertSettings(req, res) {
  const parsed = alertsSettingsSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      error: { code: "validation_error", message: "invalid alert settings" },
    });
  }
  const body = parsed.data;
  try {
    const current = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [
      req.restaurant_id,
    ]);
    if (current.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "restaurant not found" } });
    }
    const settings = current.rows[0].settings || {};
    const existing = settings.alerts || {};
    settings.alerts = {
      email: body.email !== undefined ? body.email : existing.email || "",
      enabled: body.enabled !== undefined ? body.enabled : existing.enabled !== false,
      low_stock: body.low_stock !== undefined ? body.low_stock : existing.low_stock !== false,
      overdue: body.overdue !== undefined ? body.overdue : existing.overdue !== false,
      overdue_minutes:
        body.overdue_minutes !== undefined
          ? body.overdue_minutes
          : Number(existing.overdue_minutes) || 20,
      daily_summary:
        body.daily_summary !== undefined ? body.daily_summary : existing.daily_summary === true,
      shift_summary:
        body.shift_summary !== undefined ? body.shift_summary : existing.shift_summary !== false,
      summary_hour:
        body.summary_hour !== undefined
          ? body.summary_hour
          : existing.summary_hour === undefined
            ? 22
            : Number(existing.summary_hour),
      cooldown_minutes:
        body.cooldown_minutes !== undefined
          ? body.cooldown_minutes
          : Number(existing.cooldown_minutes) || 60,
      service_request:
        body.service_request !== undefined ? body.service_request : existing.service_request !== false,
      service_request_minutes:
        body.service_request_minutes !== undefined
          ? body.service_request_minutes
          : Number(existing.service_request_minutes) || 10,
      cash_short: body.cash_short !== undefined ? body.cash_short : existing.cash_short !== false,
      cash_short_amount:
        body.cash_short_amount !== undefined
          ? body.cash_short_amount
          : Number(existing.cash_short_amount) || 0,
      cash_short_pct:
        body.cash_short_pct !== undefined ? body.cash_short_pct : Number(existing.cash_short_pct) || 0,
      margin: body.margin !== undefined ? body.margin : existing.margin !== false,
      telegram_chat_id:
        body.telegram_chat_id !== undefined
          ? body.telegram_chat_id
          : existing.telegram_chat_id || existing.telegramChatId || "",
      telegram_bot_token:
        body.telegram_bot_token !== undefined
          ? body.telegram_bot_token
          : existing.telegram_bot_token || existing.telegramBotToken || "",
    };
    await pool.query(
      "UPDATE restaurants SET settings = $1::jsonb, updated_at = now() WHERE id = $2",
      [JSON.stringify(settings), req.restaurant_id]
    );
    res.json({ alerts: settings.alerts });
  } catch (err) {
    handleError(res, err, req);
  }
}

// POST /api/settings/alerts/run - one sweep now, so the owner can see it work.
async function runAlertsNow(req, res) {
  try {
    const { runAlertSweep } = require("../services/manager-alerts");
    const result = await runAlertSweep(req.restaurant_id);
    res.json({ result });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function sendTestAlertEmail(req, res) {
  try {
    await sendTestAlert(req.restaurant_id);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: { code: "alert_test_failed", message: err.message } });
  }
}

async function getCurrencySettings(req, res) {
  try {
    const result = await pool.query(
      "SELECT currency FROM restaurants WHERE id = $1",
      [req.restaurant_id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "restaurant not found" } });
    }
    res.json({ currency: result.rows[0].currency || "SAR" });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function updateCurrencySettings(req, res) {
  const currency = String((req.body || {}).currency || "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    return res.status(400).json({
      error: { code: "validation_error", message: "currency must be a 3-letter code" },
    });
  }
  try {
    const result = await pool.query(
      "UPDATE restaurants SET currency = $1, updated_at = now() WHERE id = $2 RETURNING currency",
      [currency, req.restaurant_id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "restaurant not found" } });
    }
    res.json({ currency: result.rows[0].currency });
  } catch (err) {
    handleError(res, err, req);
  }
}

// Read-only subscription state for the tenant admin. Billing is manual and
// has no payment gateway, so this endpoint only reports what the operator set.
async function getSubscriptionSettings(req, res) {
  try {
    const result = await pool.query(
      "SELECT subscription_plan, subscription_status, subscription_expires_at FROM restaurants WHERE id = $1",
      [req.restaurant_id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "restaurant not found" } });
    }
    const row = result.rows[0];
    res.json({
      plan: row.subscription_plan,
      status: row.subscription_status,
      expires_at: row.subscription_expires_at,
    });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function getShiftSettings(req, res) {
  try {
    const result = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [
      req.restaurant_id,
    ]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "restaurant not found" } });
    }
    const settings = result.rows[0].settings || {};
    res.json({ blind_count: settings.blind_count === true });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function updateShiftSettings(req, res) {
  const body = req.body || {};
  if (typeof body.blind_count !== "boolean") {
    return res.status(400).json({
      error: { code: "validation_error", message: "blind_count must be true or false" },
    });
  }
  try {
    const current = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [
      req.restaurant_id,
    ]);
    if (current.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "restaurant not found" } });
    }
    const settings = current.rows[0].settings || {};
    settings.blind_count = body.blind_count;
    await pool.query(
      "UPDATE restaurants SET settings = $1::jsonb, updated_at = now() WHERE id = $2",
      [JSON.stringify(settings), req.restaurant_id]
    );
    res.json({ blind_count: settings.blind_count });
  } catch (err) {
    handleError(res, err, req);
  }
}

module.exports = {
  getSmtpSettings,
  updateSmtpSettings,
  getAlertSettings,
  updateAlertSettings,
  sendTestAlertEmail,
  runAlertsNow,
  getCurrencySettings,
  updateCurrencySettings,
  getShiftSettings,
  updateShiftSettings,
  getSubscriptionSettings,
};
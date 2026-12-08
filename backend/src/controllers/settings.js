"use strict";

const { handleError } = require("../lib/http-error");

const { pool } = require("../db/pool");
const { encryptSecret } = require("../services/mfa");
const { smtpSettingsSchema } = require("../schemas/smtp-settings");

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

module.exports = { getSmtpSettings, updateSmtpSettings };
"use strict";

const bcrypt = require("bcryptjs");
const crypto = require("node:crypto");
const z = require("zod");
const { systemPool } = require("../db/system-pool");
const { fanout } = require("../ws/fanout");
const { recordAudit } = require("../lib/audit");
const { sendEmail, platformSmtpConfig } = require("../services/email");
const { notifyVerificationMailFailure } = require("../services/metrics-alerts");

const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;

// Only a hash of the one-time token is stored. A database read or backup must
// not be enough to verify an email address.
function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}
const RESEND_DAILY_DEFAULT = 5;

function resendDailyMax() {
  const n = Number(process.env.RESEND_VERIFICATION_DAILY_MAX);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : RESEND_DAILY_DEFAULT;
}

function verifyUrl(token) {
  const base = (process.env.PUBLIC_APP_URL || "").replace(/\/$/, "");
  return base ? `${base}/signup.html?verify=${token}` : null;
}

// One message for both text and HTML clients, in Arabic first and English
// after it. The token stays in the text body so mail clients that block HTML
// still show a usable code.
function buildVerificationEmail(token) {
  const link = verifyUrl(token);
  const subject = "تأكيد بريدك الإلكتروني — Verify your email for RMan";
  const text = [
    "مرحباً،",
    "",
    "يرجى تأكيد البريد الإلكتروني لحساب مدير RMan الجديد.",
    "",
    link ? `افتح هذا الرابط لتأكيد بريدك:\n${link}` : "افتح صفحة التسجيل وأدخل هذا الرمز:",
    "",
    `الرمز: ${token}`,
    "",
    "الرابط صالح لمدة 24 ساعة ويُستخدم مرة واحدة.",
    "إذا لم تنشئ حساباً في RMan، يمكنك تجاهل هذه الرسالة.",
    "",
    "--------",
    "",
    "Hello,",
    "",
    "Please confirm the email address for your new RMan admin account.",
    "",
    link
      ? `Open this link to verify your email:\n${link}`
      : "Open the sign up page and enter this code:",
    "",
    `Code: ${token}`,
    "",
    "This link works for 24 hours and can be used one time.",
    "If you did not create an RMan account, you can ignore this email.",
  ].join("\n");
  const linkHtml = link ? `<p><a href="${link}">Verify my email</a></p>` : "";
  const linkHtmlAr = link ? `<p><a href="${link}">تأكيد بريدي</a></p>` : "";
  const html = [
    '<div dir="rtl" lang="ar">',
    "<p>مرحباً،</p>",
    "<p>يرجى تأكيد البريد الإلكتروني لحساب مدير RMan الجديد.</p>",
    linkHtmlAr,
    `<p>أو أدخل هذا الرمز في صفحة التسجيل:<br><b>${token}</b></p>`,
    "<p>الرابط صالح لمدة 24 ساعة ويُستخدم مرة واحدة.</p>",
    "<p>إذا لم تنشئ حساباً في RMan، يمكنك تجاهل هذه الرسالة.</p>",
    "</div>",
    "<hr>",
    '<div dir="ltr" lang="en">',
    "<p>Hello,</p>",
    "<p>Please confirm the email address for your new RMan admin account.</p>",
    linkHtml,
    `<p>Or enter this code on the sign up page:<br><b>${token}</b></p>`,
    "<p>This link works for 24 hours and can be used one time.</p>",
    "<p>If you did not create an RMan account, you can ignore this email.</p>",
    "</div>",
  ].join("");
  return { subject, text, html };
}

// Send with a short timeout and one retry on a temporary failure, so a slow
// mail server cannot hold the signup answer for long. A missing SMTP is not
// retried: another try cannot help. The result is returned, not dropped: the
// caller decides what to do when the mail was skipped or failed.
async function sendVerificationEmail(email, token) {
  const smtp = platformSmtpConfig();
  const { subject, text, html } = buildVerificationEmail(token);
  const timeoutMs = Number(process.env.VERIFY_EMAIL_TIMEOUT_MS) || 4000;
  const attempts = Math.max(1, Math.trunc(Number(process.env.VERIFY_EMAIL_ATTEMPTS)) || 2);
  const retryDelayMs = Number(process.env.VERIFY_EMAIL_RETRY_DELAY_MS) || 500;
  let lastFailure = { ok: false, reason: "smtp failed" };
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const result = await sendEmail(smtp, {
        to: email,
        subject,
        text,
        html,
        timeoutMs,
        fromName: process.env.VERIFY_EMAIL_FROM_NAME || "RMan",
        replyTo: process.env.VERIFY_EMAIL_REPLY_TO || undefined,
      });
      if (result && result.ok === true) return { ok: true };
      lastFailure = {
        ok: false,
        skipped: Boolean(result && result.skipped),
        reason: (result && result.reason) || "smtp failed",
      };
      if (lastFailure.skipped) return lastFailure;
    } catch (err) {
      lastFailure = { ok: false, reason: (err && err.message) || "smtp failed" };
    }
    if (attempt < attempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }
  return lastFailure;
}

function normalizeEmail(value) {
  return value ? String(value).trim().toLowerCase() : null;
}

function parseTaxRate(value) {
  if (value === undefined || value === null || value === "") return 0.15;
  const n = Number(value);
  if (!Number.isFinite(n)) return 0.15;
  return Math.min(1, Math.max(0, n));
}

function operatorDetails(operator) {
  return {
    platform_operator_id: operator.id,
    platform_operator_phone: operator.phone,
  };
}

async function provisionTenant(req, res) {
  const operator = req.platformOperator;

  const { name, adminName, adminPhone, adminPassword, adminEmail, timezone, currency } = req.body || {};
  if (!name || !adminName || !adminPhone || !adminPassword) {
    return res.status(400).json({ error: { code: "validation_error", message: "missing required fields" } });
  }
  const adminEmailValue = normalizeEmail(adminEmail);
  if (adminEmailValue && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmailValue)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid email" } });
  }
  const client = await systemPool.connect();
  let restaurantId;
  let adminId;
  let verifyToken = null;
  try {
    await client.query("BEGIN");
    // Serialize admins that claim the same email at the same moment.
    if (adminEmailValue) {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`email:${adminEmailValue}`]);
      const emailTaken = await client.query(
        "SELECT 1 FROM staff WHERE lower(email) = $1 AND role = 'admin' AND is_active = TRUE LIMIT 1",
        [adminEmailValue]
      );
      if (emailTaken.rows.length > 0) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: { code: "email_in_use", message: "this email is not available for signup" } });
      }
    }
    const restaurant = await client.query(
      `INSERT INTO restaurants (name, phone, timezone, currency)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [name, adminPhone, timezone || "Asia/Riyadh", currency || "SAR"]
    );
    restaurantId = restaurant.rows[0].id;

    const passwordHash = await bcrypt.hash(adminPassword, 10);
    const hasEmail = Boolean(adminEmailValue);
    verifyToken = hasEmail ? crypto.randomBytes(32).toString("hex") : null;
    const verifyTokenHash = verifyToken ? hashToken(verifyToken) : null;
    const verifyExpires = hasEmail ? new Date(Date.now() + VERIFY_TTL_MS) : null;
    const staff = await client.query(
      `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, is_active,
                          email, email_verified, email_verification_token, email_verification_expires,
                          verification_sent_at)
       VALUES ($1, $2, $3, 'admin', $4, TRUE, $5, $6, $7, $8, $9)
       RETURNING id`,
      [
        restaurantId,
        adminName,
        adminPhone,
        passwordHash,
        adminEmailValue,
        !hasEmail,
        verifyTokenHash,
        verifyExpires,
        hasEmail ? new Date() : null,
      ]
    );
    adminId = staff.rows[0].id;

    await client.query("COMMIT");
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackErr) {
      /* ignore */
    }
    return res.status(500).json({ error: { code: "provision_failed", message: err.message } });
  } finally {
    client.release();
  }

  await recordAudit(systemPool, {
    restaurant_id: restaurantId,
    user: { role: "platform_operator" },
    action: "tenant.provisioned",
    entity_type: "tenant",
    entity_id: restaurantId,
    details: { ...operatorDetails(operator), name, admin_id: adminId },
  });

  let emailSent = false;
  let verificationRequired = false;
  if (verifyToken) {
    const result = await sendVerificationEmail(adminEmailValue, verifyToken);
    emailSent = result.ok;
    if (result.ok) {
      verificationRequired = true;
    } else {
      if (req.log) req.log.warn({ reason: result.reason, admin_id: adminId }, "provision verification email not sent");
      notifyVerificationMailFailure({ restaurantId, staffId: adminId, reason: result.reason }).catch(() => {});
      await systemPool
        .query(
          `UPDATE staff
              SET email_verified = TRUE,
                  email_verification_token = NULL,
                  email_verification_expires = NULL
            WHERE id = $1 AND email_verification_token = $2`,
          [adminId, hashToken(verifyToken)]
        )
        .catch(() => {});
    }
  }

  return res.status(201).json({
    restaurant_id: restaurantId,
    admin_id: adminId,
    verification_required: verificationRequired,
    verification_email_sent: emailSent,
  });
}

async function archiveTenant(req, res) {
  const operator = req.platformOperator;
  const { id } = req.params;
  const result = await systemPool.query(
    "UPDATE restaurants SET archived_at = now() WHERE id = $1 RETURNING id",
    [id]
  );
  if (result.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "tenant not found" } });
  }
  // An archived restaurant loses its live sockets at once on every instance,
  // not on reconnect.
  fanout.closeTenant(id);
  await recordAudit(systemPool, {
    restaurant_id: id,
    user: { role: "platform_operator" },
    action: "tenant.archived",
    entity_type: "tenant",
    entity_id: id,
    details: operatorDetails(operator),
  });
  return res.json({ archived: true, id });
}

async function restoreTenant(req, res) {
  const operator = req.platformOperator;
  const { id } = req.params;
  const result = await systemPool.query(
    "UPDATE restaurants SET archived_at = NULL WHERE id = $1 RETURNING id",
    [id]
  );
  if (result.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "tenant not found" } });
  }
  await recordAudit(systemPool, {
    restaurant_id: id,
    user: { role: "platform_operator" },
    action: "tenant.restored",
    entity_type: "tenant",
    entity_id: id,
    details: operatorDetails(operator),
  });
  return res.json({ restored: true, id });
}

/**
 * GET /api/tenants/:id/export - platform operator only (see middleware).
 * Returns every row that belongs to the tenant, grouped by table, and writes
 * one audit row with the operator id.
 */
async function exportTenant(req, res) {
  const { id } = req.params;
  if (!z.guid().safeParse(id).success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid tenant id" } });
  }
  const operator = req.platformOperator;

  // Secret-like keys are stripped from both top-level columns and nested JSON values.
  const SECRET_RE = /hash|secret|token|password|pin|api[_-]?key|access[_-]?key|private[_-]?key/i;
  function stripNestedSecrets(value) {
    if (Array.isArray(value)) {
      value.forEach(stripNestedSecrets);
      return value;
    }
    if (value && typeof value === "object") {
      for (const key of Object.keys(value)) {
        if (SECRET_RE.test(key)) {
          delete value[key];
        } else {
          stripNestedSecrets(value[key]);
        }
      }
    }
    return value;
  }
  async function safeColumns(table) {
    const { rows } = await systemPool.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1`,
      [table]
    );
    return rows.map((r) => r.column_name).filter((c) => !SECRET_RE.test(c) && c.toLowerCase() !== "csid");
  }

  const restaurantCols = (await safeColumns("restaurants")).join(", ");
  const restaurantResult = await systemPool.query(
    `SELECT ${restaurantCols || "*"} FROM restaurants WHERE id = $1`,
    [id]
  );
  if (restaurantResult.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "tenant not found" } });
  }

  const { rows: tableRows } = await systemPool.query(
    `SELECT c.table_name
       FROM information_schema.columns c
       JOIN information_schema.tables t
         ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = 'public'
        AND c.column_name = 'restaurant_id'
        AND t.table_type = 'BASE TABLE'
      ORDER BY c.table_name`
  );
  const tables = tableRows.map((r) => r.table_name).filter((t) => t !== "schema_migrations");
  // Strip secrets nested inside JSON columns (smtp.password_encrypted, api keys, etc.).
  for (const row of restaurantResult.rows) {
    stripNestedSecrets(row);
  }
  const data = { restaurants: restaurantResult.rows };
  for (const table of tables) {
    const cols = await safeColumns(table);
    if (cols.length === 0) {
      data[table] = [];
      continue;
    }
    const result = await systemPool.query(
      `SELECT ${cols.map((c) => `"${c}"`).join(", ")} FROM "${table}" WHERE restaurant_id = $1`,
      [id]
    );
    result.rows.forEach(stripNestedSecrets);
    data[table] = result.rows;
  }

  await recordAudit(systemPool, {
    restaurant_id: id,
    user: { role: "platform_operator" },
    action: "tenant.exported",
    entity_type: "tenant",
    entity_id: id,
    details: operatorDetails(operator),
  });

  return res.json({ restaurant_id: id, tables: data });
}

async function selfServeSignup(req, res) {
  if (process.env.SELF_SERVE_SIGNUP_ENABLED !== "true") {
    return res.status(403).json({ error: { code: "signup_disabled", message: "self-serve signup is disabled" } });
  }
  const { name, adminName, adminPhone, adminPassword, adminEmail, timezone, currency, tablesCount, taxRate } = req.body || {};
  if (!name || !adminName || !adminPhone || !adminPassword) {
    return res.status(400).json({ error: { code: "validation_error", message: "missing required fields" } });
  }
  // Enforce a minimum password strength (8 characters).
  if (String(adminPassword).length < 8) {
    return res.status(400).json({ error: { code: "validation_error", message: "password must be at least 8 characters" } });
  }
  const adminEmailValue = normalizeEmail(adminEmail);
  if (adminEmailValue && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmailValue)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid email" } });
  }
  const client = await systemPool.connect();
  let restaurantId;
  let adminId;
  let verifyToken = null;
  try {
    await client.query("BEGIN");
    // Serialize signups that use the same phone across tenants to avoid a race.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [adminPhone]);
    const existing = await client.query(
      "SELECT 1 FROM staff WHERE phone = $1 LIMIT 1",
      [adminPhone]
    );
    if (existing.rows.length > 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        error: {
          code: "phone_in_use",
          message: "this phone is not available for signup; sign in or use another phone",
        },
      });
    }
    // Serialize admins that claim the same email at the same moment.
    if (adminEmailValue) {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`email:${adminEmailValue}`]);
      const emailTaken = await client.query(
        "SELECT 1 FROM staff WHERE lower(email) = $1 AND role = 'admin' AND is_active = TRUE LIMIT 1",
        [adminEmailValue]
      );
      if (emailTaken.rows.length > 0) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: { code: "email_in_use", message: "this email is not available" } });
      }
    }
    const nTables = Math.max(1, Math.min(50, Math.trunc(Number(tablesCount)) || 5));
    const restaurant = await client.query(
      `INSERT INTO restaurants (name, phone, timezone, currency, tax_rate)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [name, adminPhone, timezone || "Asia/Riyadh", currency || "SAR", parseTaxRate(taxRate)]
    );
    restaurantId = restaurant.rows[0].id;
    const passwordHash = await bcrypt.hash(adminPassword, 10);
    const hasEmail = Boolean(adminEmailValue);
    verifyToken = hasEmail ? crypto.randomBytes(32).toString("hex") : null;
    const verifyTokenHash = verifyToken ? hashToken(verifyToken) : null;
    const verifyExpires = hasEmail ? new Date(Date.now() + VERIFY_TTL_MS) : null;
    const staff = await client.query(
      `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, is_active,
                          email, email_verified, email_verification_token, email_verification_expires,
                          verification_sent_at)
       VALUES ($1, $2, $3, 'admin', $4, TRUE, $5, $6, $7, $8, $9)
       RETURNING id`,
      [restaurantId, adminName, adminPhone, passwordHash, adminEmailValue, !hasEmail, verifyTokenHash, verifyExpires, hasEmail ? new Date() : null]
    );
    adminId = staff.rows[0].id;
    // Default branch and tables for the new restaurant.
    await client.query(
      "INSERT INTO branches (restaurant_id, name) VALUES ($1, $2)",
      [restaurantId, "Main"]
    );
    for (let i = 1; i <= nTables; i++) {
      await client.query(
        "INSERT INTO tables (restaurant_id, table_number, capacity) VALUES ($1, $2, $3)",
        [restaurantId, i, 4]
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    try { await client.query("ROLLBACK"); } catch (e) { /* ignore */ }
    return res.status(500).json({ error: { code: "signup_failed", message: err.message } });
  } finally {
    client.release();
  }
  let emailSent = false;
  let verificationRequired = false;
  if (verifyToken) {
    const result = await sendVerificationEmail(adminEmailValue, verifyToken);
    emailSent = result.ok;
    if (result.ok) {
      verificationRequired = true;
    } else {
      // The mail did not leave the server (no SMTP, or the send failed). The
      // admin must not stay locked out with no way to verify the account.
      if (req.log) req.log.warn({ reason: result.reason, admin_id: adminId }, "verification email not sent");
      notifyVerificationMailFailure({
        restaurantId,
        staffId: adminId,
        reason: result.reason,
      }).catch(() => {});
      try {
        await systemPool.query(
          `UPDATE staff
              SET email_verified = TRUE,
                  email_verification_token = NULL,
                  email_verification_expires = NULL
            WHERE id = $1 AND email_verification_token = $2`,
          [adminId, hashToken(verifyToken)]
        );
      } catch (err) {
        if (req.log) req.log.error({ err, admin_id: adminId }, "could not unlock unverified admin");
      }
    }
  }
  return res.status(201).json({
    restaurant_id: restaurantId,
    admin_id: adminId,
    verification_required: verificationRequired,
    verification_email_sent: emailSent,
  });
}

async function verifyEmailToken(req, res) {
  const token = String((req.body && req.body.token) || req.query.token || "").trim();
  if (!token) {
    return res.status(400).json({ error: { code: "validation_error", message: "token required" } });
  }
  try {
    const r = await systemPool.query(
      `UPDATE staff
          SET email_verified = TRUE,
              email_verification_token = NULL,
              email_verification_expires = NULL
        WHERE email_verification_token = $1
          AND (email_verification_expires IS NULL OR email_verification_expires > now())
        RETURNING id`,
      [hashToken(token)]
    );
    if (r.rows.length === 0) {
      return res.status(400).json({ error: { code: "invalid_token", message: "invalid or expired token" } });
    }
    return res.json({ verified: true });
  } catch (err) {
    return res.status(500).json({ error: { code: "verify_failed", message: err.message } });
  }
}

// POST /api/tenants/resend-verification
// The answer is the same for every phone so the endpoint does not reveal which
// accounts exist. The throttle, the daily cap and the token swap live in one
// conditional UPDATE. Two resends at the same moment cannot both send.
async function resendVerificationEmail(req, res) {
  const phone = String((req.body && req.body.phone) || "").trim();
  if (!phone) {
    return res.status(400).json({ error: { code: "validation_error", message: "phone required" } });
  }
  const generic = {
    ok: true,
    message: "If this phone has an unverified account, a new verification email was sent.",
  };
  try {
    const { rows } = await systemPool.query(
      `SELECT id, restaurant_id, email, email_verification_token, email_verification_expires,
              verification_sent_at, verification_resend_day, verification_resend_count
         FROM staff
        WHERE phone = $1 AND role = 'admin' AND is_active = TRUE
          AND email IS NOT NULL AND email_verified = FALSE`,
      [phone]
    );
    const dailyMax = resendDailyMax();
    const expires = new Date(Date.now() + VERIFY_TTL_MS);
    for (const row of rows) {
      const token = crypto.randomBytes(32).toString("hex");
      const tokenHash = hashToken(token);
      const updated = await systemPool.query(
        `UPDATE staff
            SET email_verification_token = $1,
                email_verification_expires = $2,
                verification_sent_at = now(),
                verification_resend_day = (now() AT TIME ZONE 'Asia/Riyadh')::date,
                verification_resend_count = CASE
                  WHEN verification_resend_day = (now() AT TIME ZONE 'Asia/Riyadh')::date
                    THEN verification_resend_count + 1
                  ELSE 1
                END
          WHERE id = $3
            AND email_verified = FALSE
            AND (verification_sent_at IS NULL
                 OR verification_sent_at <= now() - interval '60 seconds')
            AND (CASE
                  WHEN verification_resend_day = (now() AT TIME ZONE 'Asia/Riyadh')::date
                    THEN verification_resend_count
                  ELSE 0
                END) < $4
          RETURNING id`,
        [tokenHash, expires, row.id, dailyMax]
      );
      if (updated.rowCount === 0) continue;
      const result = await sendVerificationEmail(row.email, token);
      if (!result.ok) {
        if (req.log) req.log.warn({ reason: result.reason, staff_id: row.id }, "verification email resend failed");
        notifyVerificationMailFailure({
          restaurantId: row.restaurant_id,
          staffId: row.id,
          reason: result.reason,
        }).catch(() => {});
        // Put the previous token back so a failed send changes nothing. The
        // token check stops this from overwriting a newer resend.
        await systemPool
          .query(
            `UPDATE staff
                SET email_verification_token = $1,
                    email_verification_expires = $2,
                    verification_sent_at = $3,
                    verification_resend_day = $4,
                    verification_resend_count = $5
              WHERE id = $6 AND email_verification_token = $7`,
            [
              row.email_verification_token,
              row.email_verification_expires,
              row.verification_sent_at,
              row.verification_resend_day,
              row.verification_resend_count,
              row.id,
              tokenHash,
            ]
          )
          .catch(() => {});
      }
    }
  } catch (err) {
    if (req.log) req.log.error({ err }, "resend verification failed");
  }
  return res.json(generic);
}

// Set a new email on one admin and mail a fresh verification link. If the mail
// is skipped or fails, the account stays verified and usable (never locked
// out) and platform ops get one alert. The caller passes its own db handle:
// the tenant pool for a signed-in admin, systemPool for the platform operator.
async function issueEmailVerification(db, { staffId, restaurantId, email, requireVerification = true }) {
  const token = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashToken(token);
  const expires = new Date(Date.now() + VERIFY_TTL_MS);
  await db.query(
    `UPDATE staff
        SET email = $1,
            email_verified = CASE WHEN $6 THEN FALSE ELSE email_verified END,
            email_verification_token = $2,
            email_verification_expires = $3,
            verification_sent_at = now(),
            verification_resend_day = NULL,
            verification_resend_count = 0
      WHERE id = $4 AND restaurant_id = $5`,
    [email, tokenHash, expires, staffId, restaurantId, requireVerification]
  );
  const result = await sendVerificationEmail(email, token);
  if (!result.ok) {
    notifyVerificationMailFailure({ restaurantId, staffId, reason: result.reason }).catch(() => {});
    // Only clear our own token: a newer request may have issued another one.
    await db
      .query(
        `UPDATE staff
            SET email_verified = CASE WHEN $3 THEN TRUE ELSE email_verified END,
                email_verification_token = NULL,
                email_verification_expires = NULL
          WHERE id = $1 AND restaurant_id = $2 AND email_verification_token = $4`,
        [staffId, restaurantId, requireVerification, tokenHash]
      )
      .catch(() => {});
    return { sent: false, required: false, reason: result.reason };
  }
  return { sent: true, required: true };
}

module.exports = {
  provisionTenant,
  archiveTenant,
  restoreTenant,
  exportTenant,
  selfServeSignup,
  verifyEmailToken,
  resendVerificationEmail,
  issueEmailVerification,
};

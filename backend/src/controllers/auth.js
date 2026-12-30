"use strict";

const bcrypt = require("bcryptjs");

const { pool } = require("../db/pool");
const { systemPool } = require("../db/system-pool");
const { runWithTenant } = require("../db/tenant-context");
const { generateRefreshToken, parseRefreshToken, revokeRefreshToken } = require("../services/auth-session");
const mfaService = require("../services/mfa");
const mfaController = require("../controllers/mfa");
const { isTenantArchived, tenantArchived } = require("../services/tenant-status");
const { issueEmailVerification } = require("./tenants");

function clientIp(req) {
  // Never read X-Forwarded-For from the request: a client can write it and
  // spoof or rotate its IP to evade the login lockout. Trust the proxy chain
  // Express resolves from app.set('trust proxy', ...) (app.js), which only
  // honours X-Forwarded-For when the immediate peer is a trusted proxy.
  return (req.ip || (req.socket && req.socket.remoteAddress) || null);
}

/**
 * POST /api/auth/login
 * Body: { restaurant_id?, phone, password }
 * Returns: { access_token, refresh_token, user: { id, name, role, restaurant_id, phone } }
 * Errors: 401 wrong password, 404 user not found, 403 locked out
 */
async function login(req, res) {
  const { phone, password, restaurant_id } = req.body;

  if (!phone || !password) {
    return res.status(400).json({
      error: {
        code: "validation_error",
        message: "phone and password are required",
      },
    });
  }

  const ip = clientIp(req);
  const userAgent = req.headers ? (req.headers["user-agent"] || null) : null;

  try {
    // Count only the failures after the last success for this phone + IP: a
    // successful login clears the lockout window, so 4 failures + a success +
    // 1 failure is not 5 in a row.
    const recent = await systemPool.query(
      `SELECT COUNT(*)::int AS c FROM login_attempts
        WHERE phone = $1 AND successful = FALSE
          AND created_at > GREATEST(
            now() - interval '15 minutes',
            COALESCE((SELECT MAX(created_at) FROM login_attempts
                       WHERE phone = $1 AND successful = TRUE
                         AND (ip IS NOT DISTINCT FROM $2::inet)), '-infinity'::timestamptz))
          AND (ip IS NOT DISTINCT FROM $2::inet)`,
      [phone, ip]
    );
    if (recent.rows[0] && recent.rows[0].c >= 5) {
      return res.status(423).json({
        error: { code: "locked_out", message: "too many failed attempts; try again later" },
      });
    }
  } catch (err) {
    // Fail open on a database error, but say so instead of hiding it.
    console.warn(`login lockout check failed: ${err && err.message}`);
  }
  // Phone is the login name and is unique inside a restaurant. While one
  // restaurant exists the lookup is unique on its own; a second tenant makes it
  // ambiguous, so the caller must then name the restaurant instead of logging
  // into whichever row came back first.
  // Cross-tenant by design: find the staff row(s) before the tenant is known.
  // A phone may legitimately exist in several restaurants (multi-restaurant staff).
  const staffResult = await systemPool.query(
    `SELECT s.id, s.name, s.role, s.restaurant_id, s.branch_id, s.password_hash, s.pin_hash, s.phone, s.theme,
            s.failed_login_attempts, s.locked_until, s.mfa_secret, s.mfa_enabled, s.email_verified,
            r.name AS restaurant_name
       FROM staff s
       LEFT JOIN restaurants r ON r.id = s.restaurant_id
      WHERE s.phone = $1 AND s.is_active = TRUE
        AND ($2::uuid IS NULL OR s.restaurant_id = $2)
      LIMIT 10`,
    [phone, restaurant_id || null]
  );

  if (staffResult.rows.length === 0) {
    await systemPool.query(
      `INSERT INTO login_attempts (restaurant_id, phone, ip, user_agent, successful)
       VALUES (NULL, $1, $2::inet, $3, FALSE)`,
      [phone, ip, userAgent]
    ).catch(() => {});
    return res.status(401).json({
      error: {
        code: "unauthenticated",
        message: "invalid credentials",
      },
    });
  }

  if (staffResult.rows.length === 1 && staffResult.rows[0].locked_until &&
      new Date(staffResult.rows[0].locked_until) > new Date()) {
    return res.status(423).json({
      error: { code: "locked_out", message: "too many failed attempts; try again later",
        retry_at: staffResult.rows[0].locked_until },
    });
  }

  // Verify the password before deciding which restaurant (if any) to use, so a
  // wrong password never locks every account that shares this phone.
  const passwordMatches = [];
  for (const row of staffResult.rows) {
    for (const hash of [row.password_hash, row.pin_hash]) {
      if (hash && (await bcrypt.compare(password, hash))) {
        passwordMatches.push(row);
        break;
      }
    }
  }

  if (passwordMatches.length === 0) {
    await systemPool.query(
      `INSERT INTO login_attempts (restaurant_id, phone, ip, user_agent, successful)
       VALUES (NULL, $1, $2::inet, $3, FALSE)`,
      [phone, ip, userAgent]
    ).catch(() => {});
    if (staffResult.rows.length === 1) {
      const acct = staffResult.rows[0];
      const attempts = Number(acct.failed_login_attempts || 0) + 1;
      const lockUntil = attempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000) : null;
      await systemPool.query(
        `UPDATE staff SET failed_login_attempts = $1, locked_until = $2, updated_at = now()
          WHERE id = $3 AND restaurant_id = $4`,
        [attempts, lockUntil, acct.id, acct.restaurant_id]
      ).catch(() => {});
    }
    return res.status(401).json({
      error: {
        code: "unauthenticated",
        message: "invalid credentials",
      },
    });
  }

  if (passwordMatches.length > 1 && !restaurant_id) {
    return res.status(409).json({
      error: {
        code: "restaurant_required",
        message: "this phone belongs to more than one restaurant; send restaurant_id",
        restaurants: passwordMatches.map((r) => ({
          id: r.restaurant_id,
          name: r.restaurant_name,
        })),
      },
    });
  }

  const user = passwordMatches[0];
  // An admin who signed up with an email must verify it before signing in.
  if (user.role === "admin" && user.email_verified === false) {
    return res.status(403).json({
      error: {
        code: "email_verification_required",
        message: "verify your email before signing in",
      },
    });
  }
  if (await isTenantArchived(user.restaurant_id)) {
    return tenantArchived(res);
  }
  // The tenant is known now. The rest of login runs on the normal pool with
  // app.restaurant_id set from the staff row.
  return runWithTenant(user.restaurant_id, () =>
    completeLogin(req, res, user, phone)
  );
}

async function completeLogin(req, res, user, phone) {
  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    return res.status(423).json({
      error: {
        code: "locked_out",
        message: "too many failed attempts; try again later",
        retry_at: user.locked_until,
      },
    });
  }

  const { mfa_code, device_id, device_name } = req.body || {};

  // MFA challenge for enrolled users.
  if (user.mfa_enabled) {
    if (!mfa_code) {
      return res.status(401).json({
        error: { code: "mfa_required", message: "mfa code is required" },
      });
    }
    let ok = mfaService.verifyTotp(mfaService.decryptSecret(user.mfa_secret), mfa_code);
    if (!ok) {
      const hash = require("../services/mfa").hashRecoveryCode(mfa_code);
      const rc = await pool.query(
        "SELECT rc.id FROM mfa_recovery_codes rc JOIN staff s ON s.id = rc.staff_id WHERE rc.staff_id = $1 AND rc.code_hash = $2 AND rc.used_at IS NULL AND s.restaurant_id = $3",
        [user.id, hash, user.restaurant_id]
      );
      if (rc.rows.length > 0) {
        ok = true;
        await pool.query(
          `UPDATE mfa_recovery_codes rc SET used_at = now()
             FROM staff s
            WHERE rc.id = $1 AND s.id = rc.staff_id AND s.restaurant_id = $2`,
          [rc.rows[0].id, user.restaurant_id]
        );
      }
    }
    if (!ok) {
      return res.status(401).json({
        error: { code: "unauthenticated", message: "invalid mfa code" },
      });
    }
  }

  // Device enforcement (only when a device_id is supplied).
  if (device_id) {
    const dev = await mfaController.enforceDevice(pool, user.id, user.restaurant_id, device_id, device_name);
    if (!dev.ok) {
      return res.status(dev.status).json({
        error: { code: dev.code, message: dev.message },
      });
    }
  }

  // Successful login clears the lockout window.
  await pool.query(
    `UPDATE staff
        SET last_login_at = now(), failed_login_attempts = 0, locked_until = NULL
      WHERE id = $1 AND restaurant_id = $2`,
    [user.id, user.restaurant_id]
  );
  await pool.query(
    `INSERT INTO login_attempts (restaurant_id, phone, ip, user_agent, successful)
     VALUES ($1, $2, $3::inet, $4, TRUE)`,
    [user.restaurant_id, phone, clientIp(req), (req.headers && req.headers["user-agent"]) || null]
  ).catch(() => {});

  // generate access + refresh tokens (refresh token is persisted in DB)
  const tokens = await generateRefreshToken(user.id, user.restaurant_id);
  const accessToken = tokens.access_token;
  const refreshToken = tokens.refresh_token;

  // return user info (exclude password_hash)
  const safeUser = { ...user };
  delete safeUser.password_hash;
  delete safeUser.pin_hash;
  delete safeUser.failed_login_attempts;
  delete safeUser.locked_until;
  delete safeUser.mfa_secret;
  // The till shows the order total before the server ever sees it, so it needs
  // the same VAT settings the order will be created with.
  const settings = await pool.query(
    "SELECT tax_mode, tax_rate, currency FROM restaurants WHERE id = $1",
    [user.restaurant_id]
  );
  safeUser.restaurant = settings.rows[0]
    ? {
        tax_mode: settings.rows[0].tax_mode,
        tax_rate: Number(settings.rows[0].tax_rate),
        currency: settings.rows[0].currency || "SAR",
      }
    : { currency: "SAR" };
  res.json({
    access_token: accessToken,
    refresh_token: refreshToken,
    user: safeUser,
  });
}

/**
 * GET /api/auth/me
 * Returns the signed-in user's profile (used by the shared nav to show the real name).
 * Returns: { user: { id, name, role, restaurant_id, branch_id, phone } }
 */
async function me(req, res) {
  const result = await pool.query(
    `SELECT s.id, s.name, s.role, s.restaurant_id, s.branch_id, s.phone, s.theme, s.email,
            r.tax_mode, r.tax_rate, r.currency
       FROM staff s
       JOIN restaurants r ON r.id = s.restaurant_id
      WHERE s.id = $1 AND s.is_active = TRUE AND s.restaurant_id = $2`,
    [req.user.sub, req.restaurant_id]
  );

  if (result.rows.length === 0) {
    return res.status(401).json({
      error: { code: "unauthenticated", message: "user not found" },
    });
  }

  const { tax_mode, tax_rate, currency, ...user } = result.rows[0];
  res.json({
    user: {
      ...user,
      restaurant: { tax_mode, tax_rate: Number(tax_rate), currency: currency || "SAR" },
    },
  });
}

/**
 * POST /api/auth/refresh
 * Body: { refresh_token }
 * Returns: { access_token, refresh_token }
 */
async function refresh(req, res) {
  const { refresh_token } = req.body;

  if (!refresh_token) {
    return res.status(400).json({
      error: {
        code: "validation_error",
        message: "refresh_token is required",
      },
    });
  }

  try {
    const newTokens = await parseRefreshToken(refresh_token);
    res.json(newTokens);
  } catch (err) {
    if (err.code === "tenant_archived") {
      return tenantArchived(res);
    }
    res.status(401).json({
      error: {
        code: "unauthenticated",
        message: err.message,
      },
    });
  }
}

/**
 * POST /api/auth/logout
 * Body: { refresh_token } (optional; if provided, revokes it)
 * Returns: 204 No Content
 */
async function logout(req, res) {
  const { refresh_token } = req.body || {};
  if (refresh_token) {
    try {
      await revokeRefreshToken(refresh_token);
    } catch (e) {
      // ignore; best-effort
    }
  }
  res.status(204).send();
}

/**
 * PATCH /api/auth/theme
 * Body: { theme: "dark" | "light" }
 * Stores the user's own preference, so it follows them to another device.
 */
async function updateTheme(req, res) {
  const theme = req.body && req.body.theme;
  if (theme !== "dark" && theme !== "light") {
    return res.status(400).json({
      error: { code: "validation_error", message: "theme must be dark or light" },
    });
  }
  const result = await pool.query(
    "UPDATE staff SET theme = $1, updated_at = now() WHERE id = $2 AND restaurant_id = $3 AND is_active = TRUE RETURNING id, theme",
    [theme, req.user.sub, req.restaurant_id]
  );
  if (result.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "staff not found" } });
  }
  res.json({ theme: result.rows[0].theme });
}

// PATCH /api/auth/email
// Body: { email, password }. The admin confirms the change with the current
// password. A new verification link goes out; if mail is not configured or
// fails, the email is still saved and the account stays usable.
async function updateEmail(req, res) {
  if (!req.user || req.user.role !== "admin") {
    return res.status(403).json({ error: { code: "forbidden", message: "admin only" } });
  }
  const email = String((req.body && req.body.email) || "").trim().toLowerCase();
  const password = String((req.body && req.body.password) || "");
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid email" } });
  }
  if (!password) {
    return res.status(400).json({ error: { code: "validation_error", message: "password required" } });
  }
  const found = await pool.query(
    "SELECT password_hash FROM staff WHERE id = $1 AND restaurant_id = $2 AND role = 'admin' AND is_active = TRUE",
    [req.user.sub, req.restaurant_id]
  );
  if (found.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "staff not found" } });
  }
  const hash = found.rows[0].password_hash;
  const ok = hash ? await bcrypt.compare(password, hash) : false;
  if (!ok) {
    return res.status(401).json({ error: { code: "unauthenticated", message: "invalid password" } });
  }
  const taken = await systemPool.query(
    "SELECT 1 FROM staff WHERE lower(email) = $1 AND role = 'admin' AND is_active = TRUE AND id <> $2 LIMIT 1",
    [email, req.user.sub]
  );
  if (taken.rows.length > 0) {
    return res.status(409).json({
      error: { code: "email_in_use", message: "this email is already used by another admin account" },
    });
  }
  const outcome = await issueEmailVerification(pool, {
    staffId: req.user.sub,
    restaurantId: req.restaurant_id,
    email,
  });
  return res.json({
    email,
    verification_required: outcome.required,
    verification_email_sent: outcome.sent,
  });
}

// POST /api/auth/verify-email/send
// Send a verification link to the email saved on the signed-in admin account.
async function sendMyEmailVerification(req, res) {
  if (!req.user || req.user.role !== "admin") {
    return res.status(403).json({ error: { code: "forbidden", message: "admin only" } });
  }
  const found = await pool.query(
    "SELECT email FROM staff WHERE id = $1 AND restaurant_id = $2 AND role = 'admin' AND is_active = TRUE",
    [req.user.sub, req.restaurant_id]
  );
  if (found.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "staff not found" } });
  }
  const email = found.rows[0].email;
  if (!email) {
    return res.status(400).json({ error: { code: "validation_error", message: "no email saved" } });
  }
  // Sending a mail from settings must never clear email_verified: a verified
  // admin stays verified even if the mail is slow or fails.
  const outcome = await issueEmailVerification(pool, {
    staffId: req.user.sub,
    restaurantId: req.restaurant_id,
    email,
    requireVerification: false,
  });
  return res.json({
    ok: true,
    verification_required: outcome.required,
    verification_email_sent: outcome.sent,
  });
}

module.exports = {
  me, login, refresh, logout, updateTheme, updateEmail, sendMyEmailVerification };
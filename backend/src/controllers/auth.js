"use strict";

const bcrypt = require("bcryptjs");

const { pool } = require("../db/pool");
const { systemPool } = require("../db/system-pool");
const { runWithTenant } = require("../db/tenant-context");
const { generateRefreshToken, parseRefreshToken, revokeRefreshToken } = require("../services/auth-session");
const mfaService = require("../services/mfa");
const mfaController = require("../controllers/mfa");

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

  // Phone is the login name and is unique inside a restaurant. While one
  // restaurant exists the lookup is unique on its own; a second tenant makes it
  // ambiguous, so the caller must then name the restaurant instead of logging
  // into whichever row came back first.
  // Cross-tenant by design: find the staff row before the tenant is known.
  const staffResult = await systemPool.query(
    `SELECT id, name, role, restaurant_id, branch_id, password_hash, pin_hash, phone, theme,
            failed_login_attempts, locked_until, mfa_secret, mfa_enabled
       FROM staff
      WHERE phone = $1 AND is_active = TRUE
        AND ($2::uuid IS NULL OR restaurant_id = $2)
      LIMIT 2`,
    [phone, restaurant_id || null]
  );

  if (staffResult.rows.length > 1) {
    return res.status(409).json({
      error: {
        code: "restaurant_required",
        message: "this phone belongs to more than one restaurant; send restaurant_id",
      },
    });
  }

  if (staffResult.rows.length === 0) {
    await systemPool.query(
      `INSERT INTO login_attempts (restaurant_id, phone, successful)
       VALUES (NULL, $1, FALSE)`,
      [phone]
    ).catch(() => {});
    return res.status(401).json({
      error: {
        code: "unauthenticated",
        message: "invalid credentials",
      },
    });
  }

  const user = staffResult.rows[0];
  const restaurantResult = await systemPool.query(
    `SELECT archived_at FROM restaurants WHERE id = $1`,
    [user.restaurant_id]
  );
  if (restaurantResult.rows[0] && restaurantResult.rows[0].archived_at) {
    return res.status(403).json({
      error: { code: "tenant_archived", message: "tenant is archived" },
    });
  }
  // The tenant is known now. The rest of login runs on the normal pool with
  // app.restaurant_id set from the staff row.
  return runWithTenant(user.restaurant_id, () =>
    completeLogin(req, res, user, phone, password)
  );
}

async function completeLogin(req, res, user, phone, password) {
  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    return res.status(423).json({
      error: {
        code: "locked_out",
        message: "too many failed attempts; try again later",
        retry_at: user.locked_until,
      },
    });
  }

  // admin/manager log in with a password, the rest with a 6-digit PIN.
  // A staff member may have either or both hashes stored.
  let match = false;
  for (const hash of [user.password_hash, user.pin_hash]) {
    if (hash && (await bcrypt.compare(password, hash))) {
      match = true;
      break;
    }
  }
  if (!match) {
    const attempts = Number(user.failed_login_attempts || 0) + 1;
    const shouldLock = attempts >= 5;
    await pool.query(
      `UPDATE staff
          SET failed_login_attempts = $1,
              locked_until = $2,
              updated_at = now()
        WHERE id = $3 AND restaurant_id = $4`,
      [
        shouldLock ? 0 : attempts,
        shouldLock ? new Date(Date.now() + 15 * 60 * 1000) : null,
        user.id,
        user.restaurant_id,
      ]
    );
    await pool.query(
      `INSERT INTO login_attempts (restaurant_id, phone, successful)
       VALUES ($1, $2, FALSE)`,
      [user.restaurant_id, phone]
    ).catch(() => {});
    return res.status(401).json({
      error: {
        code: "unauthenticated",
        message: "invalid credentials",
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
    `INSERT INTO login_attempts (restaurant_id, phone, successful)
     VALUES ($1, $2, TRUE)`,
    [user.restaurant_id, phone]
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
    `SELECT s.id, s.name, s.role, s.restaurant_id, s.branch_id, s.phone, s.theme,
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

async function impersonate(req, res) {
  const secret = process.env.TENANT_PROVISION_SECRET;
  if (!secret || req.get("x-tenant-provision-secret") !== secret) {
    return res.status(401).json({ error: { code: "unauthorized", message: "invalid provision secret" } });
  }

  const { restaurant_id, staff_id } = req.body || {};
  if (!restaurant_id) {
    return res.status(400).json({ error: { code: "validation_error", message: "restaurant_id is required" } });
  }

  const staffResult = await systemPool.query(
    `SELECT id, name, role, restaurant_id, phone
       FROM staff
      WHERE restaurant_id = $1
        AND is_active = TRUE
        AND ($2::uuid IS NULL OR id = $2)
      ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END
      LIMIT 1`,
    [restaurant_id, staff_id || null]
  );
  if (staffResult.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "staff not found" } });
  }

  const user = staffResult.rows[0];
  const tokens = await generateRefreshToken(user.id, user.restaurant_id);
  await systemPool.query(
    `INSERT INTO audit_log (restaurant_id, actor_id, actor_role, action, entity_type, entity_id, details)
     VALUES ($1, NULL, 'support', 'auth.impersonated', 'staff', $2, $3::jsonb)`,
    [user.restaurant_id, user.id, JSON.stringify({ support: true })]
  );

  return res.json({
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token,
    user,
  });
}

module.exports = {
  me, login, refresh, logout, updateTheme, impersonate };
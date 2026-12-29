"use strict";

const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const z = require("zod");

const { jwtSecret } = require("../config");
const { systemPool } = require("../db/system-pool");
const { recordAudit } = require("../lib/audit");
const { isTenantArchived, tenantArchived } = require("../services/tenant-status");
const mfa = require("../services/mfa");

const PLATFORM_TOKEN_TTL_SEC = 60 * 60; // 1 hour
const IMPERSONATION_TTL_SEC = 15 * 60; // 15 minutes
const MFA_SETUP_TTL_SEC = 10 * 60; // 10 minutes
const MAX_FAILED_LOGINS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

const loginSchema = z.object({
  phone: z.string().trim().min(1),
  password: z.string().min(1),
  mfa_code: z.string().trim().optional(),
});

const impersonateSchema = z.object({
  restaurant_id: z.guid(),
  staff_id: z.guid().optional(),
});

/**
 * POST /api/platform/login
 * Body: { phone, password }
 * Returns a short-lived platform operator token (no restaurant_id).
 */
async function login(req, res) {
  const parsed = loginSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      error: { code: "validation_error", message: "phone and password are required" },
    });
  }
  const { phone, password, mfa_code } = parsed.data;

  const result = await systemPool.query(
    `SELECT id, name, phone, password_hash, is_active, failed_login_attempts, locked_until,
            mfa_secret, mfa_enabled
       FROM platform_operators
      WHERE phone = $1`,
    [phone]
  );
  const operator = result.rows[0];
  if (!operator || !operator.is_active) {
    return res.status(401).json({
      error: { code: "unauthenticated", message: "invalid credentials" },
    });
  }
  if (operator.locked_until && new Date(operator.locked_until) > new Date()) {
    return res.status(429).json({
      error: {
        code: "locked_out",
        message: "too many failed attempts; try again later",
        retry_at: operator.locked_until,
      },
    });
  }

  const ok = await bcrypt.compare(password, operator.password_hash);
  if (!ok) {
    const attempts = Number(operator.failed_login_attempts || 0) + 1;
    const shouldLock = attempts >= MAX_FAILED_LOGINS;
    await systemPool.query(
      `UPDATE platform_operators
          SET failed_login_attempts = $1, locked_until = $2, updated_at = now()
        WHERE id = $3`,
      [
        shouldLock ? 0 : attempts,
        shouldLock ? new Date(Date.now() + LOCKOUT_MS) : null,
        operator.id,
      ]
    );
    return res.status(401).json({
      error: { code: "unauthenticated", message: "invalid credentials" },
    });
  }

  // Mandatory MFA. An operator without MFA enrolled gets only a short-lived
  // setup token that can reach the enroll/verify endpoints, never an access
  // token or tenant administration routes.
  if (!operator.mfa_enabled) {
    const nowSec = Math.floor(Date.now() / 1000);
    const setupToken = jwt.sign(
      {
        sub: operator.id,
        role: "platform_operator_setup",
        purpose: "mfa_setup",
        iat: nowSec,
        exp: nowSec + MFA_SETUP_TTL_SEC,
      },
      jwtSecret
    );
    return res.status(403).json({
      error: {
        code: "mfa_setup_required",
        message: "mfa setup is required before sign-in",
        setup_token: setupToken,
        expires_in: MFA_SETUP_TTL_SEC,
      },
    });
  }

  if (!mfa_code) {
    return res.status(401).json({
      error: { code: "mfa_required", message: "mfa code is required" },
    });
  }
  let mfaOk = mfa.verifyTotp(mfa.decryptSecret(operator.mfa_secret), mfa_code);
  if (!mfaOk) {
    const hash = mfa.hashRecoveryCode(mfa_code);
    const rc = await systemPool.query(
      `SELECT rc.id
         FROM platform_mfa_recovery_codes rc
         JOIN platform_operators o ON o.id = rc.operator_id
        WHERE rc.operator_id = $1 AND rc.code_hash = $2 AND rc.used_at IS NULL AND o.is_active = TRUE`,
      [operator.id, hash]
    );
    if (rc.rows.length > 0) {
      mfaOk = true;
      await systemPool.query("UPDATE platform_mfa_recovery_codes SET used_at = now() WHERE id = $1", [
        rc.rows[0].id,
      ]);
    }
  }
  if (!mfaOk) {
    return res.status(401).json({
      error: { code: "unauthenticated", message: "invalid mfa code" },
    });
  }

  // Successful login clears the lockout window.
  await systemPool.query(
    `UPDATE platform_operators
        SET failed_login_attempts = 0, locked_until = NULL, updated_at = now()
      WHERE id = $1`,
    [operator.id]
  );

  const nowSec = Math.floor(Date.now() / 1000);
  const accessToken = jwt.sign(
    {
      sub: operator.id,
      role: "platform_operator",
      iat: nowSec,
      exp: nowSec + PLATFORM_TOKEN_TTL_SEC,
    },
    jwtSecret
  );

  return res.json({
    access_token: accessToken,
    expires_in: PLATFORM_TOKEN_TTL_SEC,
    operator: { id: operator.id, name: operator.name, phone: operator.phone },
  });
}

/**
 * POST /api/platform/mfa/enroll - start TOTP enrollment for the operator
 * holding a setup token. Returns the secret once; it is stored encrypted.
 */
async function enrollMfa(req, res) {
  const operator = req.platformOperator;
  if (operator.mfa_enabled) {
    return res.status(409).json({ error: { code: "conflict", message: "mfa already enabled" } });
  }
  const secret = mfa.generateSecret();
  await systemPool.query(
    "UPDATE platform_operators SET mfa_secret = $1, updated_at = now() WHERE id = $2",
    [mfa.encryptSecret(secret), operator.id]
  );
  return res.json({
    secret,
    otpauth_url: mfa.buildOtpAuthUrl(secret, operator.phone || operator.id, "RMan Platform"),
  });
}

/**
 * POST /api/platform/mfa/verify - finish enrollment with a TOTP code and
 * return one-time recovery codes.
 */
async function verifyMfa(req, res) {
  const operator = req.platformOperator;
  const code = (req.body || {}).code;
  const result = await systemPool.query(
    "SELECT mfa_secret, mfa_enabled FROM platform_operators WHERE id = $1",
    [operator.id]
  );
  const row = result.rows[0];
  if (!row || row.mfa_enabled) {
    return res.status(409).json({ error: { code: "conflict", message: "mfa already enabled" } });
  }
  const secret = mfa.decryptSecret(row.mfa_secret);
  if (!secret) {
    return res.status(400).json({ error: { code: "validation_error", message: "enrollment not started" } });
  }
  if (!mfa.verifyTotp(secret, code)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid mfa code" } });
  }

  const recoveryCodes = mfa.generateRecoveryCodes();
  const client = await systemPool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "UPDATE platform_operators SET mfa_enabled = TRUE, mfa_verified_at = now(), updated_at = now() WHERE id = $1",
      [operator.id]
    );
    await client.query("DELETE FROM platform_mfa_recovery_codes WHERE operator_id = $1", [operator.id]);
    for (const recoveryCode of recoveryCodes) {
      await client.query(
        "INSERT INTO platform_mfa_recovery_codes (operator_id, code_hash) VALUES ($1, $2)",
        [operator.id, mfa.hashRecoveryCode(recoveryCode)]
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return res.json({ message: "mfa enabled", recovery_codes: recoveryCodes });
}

/**
 * POST /api/platform/impersonate
 * Body: { restaurant_id, staff_id? }
 * Issues a 15-minute token for one staff member, marked with impersonated_by,
 * and writes an audit row. No refresh token: support must sign in again.
 */
async function impersonate(req, res) {
  const parsed = impersonateSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      error: { code: "validation_error", message: "restaurant_id (uuid) is required" },
    });
  }
  const { restaurant_id, staff_id } = parsed.data;
  const operator = req.platformOperator;

  if (await isTenantArchived(restaurant_id)) {
    return tenantArchived(res);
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
  const staff = staffResult.rows[0];
  if (!staff) {
    return res.status(404).json({ error: { code: "not_found", message: "staff not found" } });
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const accessToken = jwt.sign(
    {
      sub: staff.id,
      role: staff.role,
      restaurant_id: staff.restaurant_id,
      impersonated_by: operator.id,
      iat: nowSec,
      exp: nowSec + IMPERSONATION_TTL_SEC,
    },
    jwtSecret
  );

  // actor_id stays NULL: platform operators are not staff rows (FK). The
  // operator id is recorded in details so the action is still traceable.
  await recordAudit(systemPool, {
    restaurant_id,
    user: { role: "platform_operator" },
    action: "auth.impersonated",
    entity_type: "staff",
    entity_id: staff.id,
    details: {
      platform_operator_id: operator.id,
      platform_operator_phone: operator.phone,
      staff_id: staff.id,
      staff_role: staff.role,
    },
  });

  return res.json({
    access_token: accessToken,
    expires_in: IMPERSONATION_TTL_SEC,
    impersonated_by: operator.id,
    user: staff,
  });
}

const quotaSchema = z.object({
  requests_per_window: z.number().int().positive(),
});

/** GET /api/platform/tenants/:id/quota - the tenant's request ceiling. */
async function getTenantQuota(req, res) {
  const { id } = req.params;
  if (!z.guid().safeParse(id).success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid tenant id" } });
  }
  const { rows } = await systemPool.query(
    "SELECT requests_per_window, updated_at FROM tenant_quotas WHERE restaurant_id = $1",
    [id]
  );
  return res.json({
    restaurant_id: id,
    requests_per_window: rows.length ? rows[0].requests_per_window : null,
    default_requests_per_window: DEFAULT_WINDOW_LIMIT(),
    updated_at: rows.length ? rows[0].updated_at : null,
  });
}

/** PUT /api/platform/tenants/:id/quota - set the tenant's request ceiling. */
async function setTenantQuota(req, res) {
  const { id } = req.params;
  if (!z.guid().safeParse(id).success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid tenant id" } });
  }
  const parsed = quotaSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      error: { code: "validation_error", message: "requests_per_window must be a positive integer" },
    });
  }
  const restaurant = await systemPool.query("SELECT id FROM restaurants WHERE id = $1", [id]);
  if (restaurant.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "tenant not found" } });
  }
  const { rows } = await systemPool.query(
    `INSERT INTO tenant_quotas (restaurant_id, requests_per_window)
     VALUES ($1, $2)
     ON CONFLICT (restaurant_id)
     DO UPDATE SET requests_per_window = EXCLUDED.requests_per_window, updated_at = now()
     RETURNING requests_per_window, updated_at`,
    [id, parsed.data.requests_per_window]
  );
  await recordAudit(systemPool, {
    restaurant_id: id,
    user: { role: "platform_operator" },
    action: "tenant.quota_updated",
    entity_type: "tenant",
    entity_id: id,
    details: {
      platform_operator_id: req.platformOperator.id,
      requests_per_window: rows[0].requests_per_window,
    },
  });
  return res.json({ restaurant_id: id, ...rows[0] });
}

function DEFAULT_WINDOW_LIMIT() {
  const limit = Number(process.env.TENANT_RATE_LIMIT_MAX);
  return Number.isFinite(limit) && limit > 0 ? limit : 1000;
}

function subscriptionJson(id, row) {
  return {
    restaurant_id: id,
    plan: row.subscription_plan,
    status: row.subscription_status,
    expires_at: row.subscription_expires_at,
  };
}

/** GET /api/platform/tenants/:id/subscription - manual subscription state. */
async function getTenantSubscription(req, res) {
  const { id } = req.params;
  if (!z.guid().safeParse(id).success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid tenant id" } });
  }
  const { rows } = await systemPool.query(
    "SELECT subscription_plan, subscription_status, subscription_expires_at FROM restaurants WHERE id = $1",
    [id]
  );
  if (rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "tenant not found" } });
  }
  return res.json(subscriptionJson(id, rows[0]));
}

const subscriptionSchema = z.object({
  plan: z.string().trim().min(1).max(40).optional(),
  subscription_plan: z.string().trim().min(1).max(40).optional(),
  status: z.string().trim().min(1).max(20).optional(),
  subscription_status: z.string().trim().min(1).max(20).optional(),
  expires_at: z.string().nullable().optional(),
  subscription_expires_at: z.string().nullable().optional(),
});

/** PUT /api/platform/tenants/:id/subscription - set manual subscription state. */
async function setTenantSubscription(req, res) {
  const { id } = req.params;
  if (!z.guid().safeParse(id).success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid tenant id" } });
  }
  const parsed = subscriptionSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid subscription" } });
  }
  const data = parsed.data;
  const plan = data.plan !== undefined ? data.plan : data.subscription_plan;
  const status = data.status !== undefined ? data.status : data.subscription_status;
  const rawExpires = data.expires_at !== undefined ? data.expires_at : data.subscription_expires_at;
  let expiresAt;
  if (rawExpires !== undefined) {
    if (rawExpires === null || rawExpires === "") {
      expiresAt = null;
    } else {
      const when = new Date(rawExpires);
      if (Number.isNaN(when.getTime())) {
        return res.status(400).json({ error: { code: "validation_error", message: "invalid expires_at" } });
      }
      expiresAt = when.toISOString();
    }
  }
  if (plan === undefined && status === undefined && expiresAt === undefined) {
    return res.status(400).json({ error: { code: "validation_error", message: "nothing to update" } });
  }
  const existing = await systemPool.query(
    "SELECT subscription_plan, subscription_status, subscription_expires_at FROM restaurants WHERE id = $1",
    [id]
  );
  if (existing.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "tenant not found" } });
  }
  const sets = [];
  const params = [id];
  if (plan !== undefined) { params.push(plan); sets.push(`subscription_plan = $${params.length}`); }
  if (status !== undefined) { params.push(status); sets.push(`subscription_status = $${params.length}`); }
  if (expiresAt !== undefined) { params.push(expiresAt); sets.push(`subscription_expires_at = $${params.length}`); }
  const { rows } = await systemPool.query(
    `UPDATE restaurants SET ${sets.join(", ")}, updated_at = now()
      WHERE id = $1
      RETURNING subscription_plan, subscription_status, subscription_expires_at`,
    params
  );
  await recordAudit(systemPool, {
    restaurant_id: id,
    user: { role: "platform_operator" },
    action: "tenant.subscription_updated",
    entity_type: "tenant",
    entity_id: id,
    details: {
      platform_operator_id: req.platformOperator.id,
      before: subscriptionJson(id, existing.rows[0]),
      after: subscriptionJson(id, rows[0]),
    },
  });
  return res.json(subscriptionJson(id, rows[0]));
}

module.exports = {
  login,
  enrollMfa,
  verifyMfa,
  impersonate,
  getTenantQuota,
  setTenantQuota,
  getTenantSubscription,
  setTenantSubscription,
  PLATFORM_TOKEN_TTL_SEC,
  IMPERSONATION_TTL_SEC,
  MFA_SETUP_TTL_SEC,
};

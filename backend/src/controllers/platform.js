"use strict";

const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const z = require("zod");

const { jwtSecret } = require("../config");
const { systemPool } = require("../db/system-pool");
const { recordAudit } = require("../lib/audit");
const { isTenantArchived, tenantArchived } = require("../services/tenant-status");

const PLATFORM_TOKEN_TTL_SEC = 60 * 60; // 1 hour
const IMPERSONATION_TTL_SEC = 15 * 60; // 15 minutes

const loginSchema = z.object({
  phone: z.string().trim().min(1),
  password: z.string().min(1),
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
  const { phone, password } = parsed.data;

  const result = await systemPool.query(
    "SELECT id, name, phone, password_hash, is_active FROM platform_operators WHERE phone = $1",
    [phone]
  );
  const operator = result.rows[0];
  const ok = operator && operator.is_active ? await bcrypt.compare(password, operator.password_hash) : false;
  if (!ok) {
    return res.status(401).json({
      error: { code: "unauthenticated", message: "invalid credentials" },
    });
  }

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

module.exports = {
  login,
  impersonate,
  getTenantQuota,
  setTenantQuota,
  PLATFORM_TOKEN_TTL_SEC,
  IMPERSONATION_TTL_SEC,
};

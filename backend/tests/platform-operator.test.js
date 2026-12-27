"use strict";

/**
 * Phase 5, item 1: platform operator security.
 *
 * - signs in on /api/platform/login with mandatory MFA and a lockout;
 * - provisions, archives and restores tenants with an audit row each;
 * - tenant routes no longer accept the shared TENANT_PROVISION_SECRET header;
 * - impersonates one staff member for 15 minutes, with an audit row;
 * - exports one tenant's data, with an audit row;
 * - a normal restaurant admin gets 403, and a platform token cannot act as a
 *   restaurant user.
 */

const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const { jwtSecret } = require("../src/config");
const {
  createPlatformOperator,
  createOperatorToken,
  deletePlatformOperator,
  loginPlatform,
  mfaCode,
  provisionTenant,
} = require("./helpers/platform-operator");

const pool = adminPool;

const OPERATOR_PHONE = "0500000088";
const PHONE_A = "0500000087";
const PHONE_B = "0500000086";
const PASSWORD = "Password@1234";

let operator;
let operatorId;
let restaurantA;
let restaurantB;
let tokenA;
let operatorToken;

const auth = (token) => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  const created = await createOperatorToken(app, {
    phone: OPERATOR_PHONE,
    name: "Support One",
  });
  operator = created.operator;
  operatorId = operator.id;
  operatorToken = created.token;

  const resA = await provisionTenant(app, operatorToken, {
    name: "Platform Tenant A",
    adminName: "Platform Tenant A Admin",
    adminPhone: PHONE_A,
    adminPassword: PASSWORD,
  });
  expect(resA.status).toBe(201);
  restaurantA = resA.body.restaurant_id;

  const resB = await provisionTenant(app, operatorToken, {
    name: "Platform Tenant B",
    adminName: "Platform Tenant B Admin",
    adminPhone: PHONE_B,
    adminPassword: PASSWORD,
  });
  expect(resB.status).toBe(201);
  restaurantB = resB.body.restaurant_id;

  const login = await request(app)
    .post("/api/auth/login")
    .send({ restaurant_id: restaurantA, phone: PHONE_A, password: PASSWORD });
  expect(login.status).toBe(200);
  tokenA = login.body.access_token;
});

afterAll(async () => {
  for (const id of [restaurantA, restaurantB].filter(Boolean)) {
    await pool
      .query("DELETE FROM audit_log WHERE restaurant_id = $1 AND action LIKE 'tenant.%'", [id])
      .catch(() => {});
    await pool.query("DELETE FROM restaurants WHERE id = $1", [id]).catch(() => {});
  }
  await deletePlatformOperator(operatorId);
  await pool.end();
});

describe("platform operator", () => {
  it("requires a platform token for tenant provision, archive and restore", async () => {
    const body = {
      name: "No Auth Tenant",
      adminName: "No Auth Admin",
      adminPhone: "0500000085",
      adminPassword: PASSWORD,
    };

    const noToken = await request(app).post("/api/tenants").send(body);
    expect(noToken.status).toBe(401);
    expect(noToken.body.error.code).toBe("unauthenticated");

    const oldSecret = await request(app)
      .post("/api/tenants")
      .set("x-tenant-provision-secret", "test-provision-secret")
      .send(body);
    expect(oldSecret.status).toBe(401);
    expect(oldSecret.body.error.code).toBe("unauthenticated");

    const asAdmin = await request(app).post("/api/tenants").set(auth(tokenA)).send(body);
    expect(asAdmin.status).toBe(403);
    expect(asAdmin.body.error.code).toBe("forbidden");

    const archiveNoAuth = await request(app).post(`/api/tenants/${restaurantA}/archive`);
    expect(archiveNoAuth.status).toBe(401);
    const archiveOldSecret = await request(app)
      .post(`/api/tenants/${restaurantA}/archive`)
      .set("x-tenant-provision-secret", "test-provision-secret");
    expect(archiveOldSecret.status).toBe(401);
    const archiveAsAdmin = await request(app)
      .post(`/api/tenants/${restaurantA}/archive`)
      .set(auth(tokenA));
    expect(archiveAsAdmin.status).toBe(403);

    const restoreAsAdmin = await request(app)
      .post(`/api/tenants/${restaurantA}/restore`)
      .set(auth(tokenA));
    expect(restoreAsAdmin.status).toBe(403);
  });

  it("provisions, archives and restores with an audit row each", async () => {
    const provisioned = await pool.query(
      `SELECT actor_role, details FROM audit_log
        WHERE restaurant_id = $1 AND action = 'tenant.provisioned'
        ORDER BY created_at DESC LIMIT 1`,
      [restaurantA]
    );
    expect(provisioned.rows).toHaveLength(1);
    expect(provisioned.rows[0].actor_role).toBe("platform_operator");
    expect(provisioned.rows[0].details.platform_operator_id).toBe(operatorId);

    const archived = await request(app)
      .post(`/api/tenants/${restaurantB}/archive`)
      .set(auth(operatorToken));
    expect(archived.status).toBe(200);
    expect(archived.body.archived).toBe(true);

    const restore = await request(app)
      .post(`/api/tenants/${restaurantB}/restore`)
      .set(auth(operatorToken));
    expect(restore.status).toBe(200);
    expect(restore.body.restored).toBe(true);

    const audit = await pool.query(
      `SELECT action, actor_role, details FROM audit_log
        WHERE restaurant_id = $1 AND action IN ('tenant.archived', 'tenant.restored')
        ORDER BY created_at ASC`,
      [restaurantB]
    );
    expect(audit.rows.map((r) => r.action)).toEqual(["tenant.archived", "tenant.restored"]);
    for (const row of audit.rows) {
      expect(row.actor_role).toBe("platform_operator");
      expect(row.details.platform_operator_id).toBe(operatorId);
    }

    const missing = await request(app)
      .post("/api/tenants/00000000-0000-4000-8000-0000000000ff/archive")
      .set(auth(operatorToken));
    expect(missing.status).toBe(404);
  });

  it("logs in with a platform token that has no restaurant_id and requires MFA", async () => {
    const bad = await loginPlatform(app, operator, { password: "wrong-password" });
    expect(bad.status).toBe(401);

    const noMfa = await loginPlatform(app, operator, { mfa_code: undefined });
    expect(noMfa.status).toBe(401);
    expect(noMfa.body.error.code).toBe("mfa_required");

    const wrongMfa = await loginPlatform(app, operator, { mfa_code: "000000" });
    expect(wrongMfa.status).toBe(401);

    const res = await loginPlatform(app, operator);
    expect(res.status).toBe(200);
    expect(res.body.operator.id).toBe(operatorId);
    expect(res.body.expires_in).toBe(3600);

    const payload = jwt.verify(res.body.access_token, jwtSecret);
    expect(payload.role).toBe("platform_operator");
    expect(payload.restaurant_id).toBeUndefined();
  });

  it("forces a new operator to enroll MFA before any access token is issued", async () => {
    const fresh = await createPlatformOperator({
      phone: "0500000075",
      name: "Fresh Operator",
      mfaEnabled: false,
    });
    try {
      const first = await loginPlatform(app, fresh, { mfa_code: undefined });
      expect(first.status).toBe(403);
      expect(first.body.error.code).toBe("mfa_setup_required");
      const setupToken = first.body.error.setup_token;
      expect(setupToken).toBeTruthy();

      const setupPayload = jwt.verify(setupToken, jwtSecret);
      expect(setupPayload.role).toBe("platform_operator_setup");

      // A setup token cannot reach tenant administration.
      const blocked = await request(app)
        .post("/api/tenants")
        .set(auth(setupToken))
        .send({ name: "Nope", adminName: "Nope", adminPhone: "0500000074", adminPassword: PASSWORD });
      expect(blocked.status).toBe(403);

      const enroll = await request(app)
        .post("/api/platform/mfa/enroll")
        .set(auth(setupToken))
        .send({});
      expect(enroll.status).toBe(200);
      expect(enroll.body.secret).toBeTruthy();
      expect(enroll.body.otpauth_url).toContain("otpauth://totp/");

      const wrongCode = await request(app)
        .post("/api/platform/mfa/verify")
        .set(auth(setupToken))
        .send({ code: "000000" });
      expect(wrongCode.status).toBe(400);

      const verify = await request(app)
        .post("/api/platform/mfa/verify")
        .set(auth(setupToken))
        .send({ code: mfaCode({ secret: enroll.body.secret }) });
      expect(verify.status).toBe(200);
      expect(Array.isArray(verify.body.recovery_codes)).toBe(true);
      expect(verify.body.recovery_codes.length).toBeGreaterThan(0);

      // Enrollment is complete: sign-in now needs a TOTP code.
      const stillMissing = await request(app)
        .post("/api/platform/login")
        .send({ phone: fresh.phone, password: fresh.password });
      expect(stillMissing.status).toBe(401);
      expect(stillMissing.body.error.code).toBe("mfa_required");

      const login = await request(app)
        .post("/api/platform/login")
        .send({
          phone: fresh.phone,
          password: fresh.password,
          mfa_code: mfaCode({ secret: enroll.body.secret }),
        });
      expect(login.status).toBe(200);

      // A recovery code works once, then is rejected.
      const recovery = verify.body.recovery_codes[0];
      const withRecovery = await request(app)
        .post("/api/platform/login")
        .send({ phone: fresh.phone, password: fresh.password, mfa_code: recovery });
      expect(withRecovery.status).toBe(200);
      const reused = await request(app)
        .post("/api/platform/login")
        .send({ phone: fresh.phone, password: fresh.password, mfa_code: recovery });
      expect(reused.status).toBe(401);
    } finally {
      await deletePlatformOperator(fresh.id);
    }
  });

  it("locks out an operator after five wrong passwords", async () => {
    const locked = await createPlatformOperator({
      phone: "0500000076",
      name: "Lockout Operator",
    });
    try {
      for (let i = 0; i < 5; i += 1) {
        const bad = await loginPlatform(app, locked, { password: "wrong-password" });
        expect(bad.status).toBe(401);
      }
      const blocked = await loginPlatform(app, locked);
      expect(blocked.status).toBe(429);
      expect(blocked.body.error.code).toBe("locked_out");
    } finally {
      await deletePlatformOperator(locked.id);
    }
  });

  it("blocks a restaurant admin from platform routes and a platform token from tenant routes", async () => {
    const asAdmin = await request(app)
      .post("/api/platform/impersonate")
      .set(auth(tokenA))
      .send({ restaurant_id: restaurantA });
    expect(asAdmin.status).toBe(403);
    expect(asAdmin.body.error.code).toBe("forbidden");

    const asPlatform = await request(app).get("/api/auth/me").set(auth(operatorToken));
    expect(asPlatform.status).toBe(401);
    expect(asPlatform.body.error.code).toBe("unauthenticated");
  });

  it("rejects platform tokens after MFA is cleared on the operator row", async () => {
    const created = await createPlatformOperator({
      phone: "0500000075",
      name: "No MFA Operator",
    });
    const login = await loginPlatform(app, created);
    expect(login.status).toBe(200);
    const token = login.body.access_token;
    try {
      await pool.query("UPDATE platform_operators SET mfa_enabled = FALSE WHERE id = $1", [
        created.id,
      ]);
      const imp = await request(app)
        .post("/api/platform/impersonate")
        .set(auth(token))
        .send({ restaurant_id: restaurantA });
      expect(imp.status).toBe(401);
      expect(imp.body.error.code).toBe("unauthenticated");

      const exp = await request(app).get(`/api/tenants/${restaurantA}/export`).set(auth(token));
      expect(exp.status).toBe(401);
      expect(exp.body.error.code).toBe("unauthenticated");
    } finally {
      await deletePlatformOperator(created.id);
    }
  });

  it("impersonates a staff member for 15 minutes and writes an audit row", async () => {
    const res = await request(app)
      .post("/api/platform/impersonate")
      .set(auth(operatorToken))
      .send({ restaurant_id: restaurantA });
    expect(res.status).toBe(200);
    expect(res.body.impersonated_by).toBe(operatorId);
    expect(res.body.user.restaurant_id).toBe(restaurantA);
    expect(res.body.user.role).toBe("admin");

    const payload = jwt.verify(res.body.access_token, jwtSecret);
    expect(payload.restaurant_id).toBe(restaurantA);
    expect(payload.impersonated_by).toBe(operatorId);
    expect(payload.exp - payload.iat).toBe(15 * 60);

    const me = await request(app).get("/api/auth/me").set(auth(res.body.access_token));
    expect(me.status).toBe(200);
    expect(me.body.user.restaurant_id).toBe(restaurantA);

    const audit = await pool.query(
      `SELECT actor_id, actor_role, action, entity_type, entity_id, details
         FROM audit_log
        WHERE restaurant_id = $1 AND action = 'auth.impersonated'
        ORDER BY created_at DESC
        LIMIT 1`,
      [restaurantA]
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].actor_id).toBeNull();
    expect(audit.rows[0].actor_role).toBe("platform_operator");
    expect(audit.rows[0].entity_id).toBe(res.body.user.id);
    expect(audit.rows[0].details.platform_operator_id).toBe(operatorId);

    const missing = await request(app)
      .post("/api/platform/impersonate")
      .set(auth(operatorToken))
      .send({ restaurant_id: "00000000-0000-4000-8000-0000000000ff" });
    expect(missing.status).toBe(404);
  });

  it("exports one tenant only, requires the platform token, and writes an audit row", async () => {
    const noToken = await request(app).get(`/api/tenants/${restaurantA}/export`);
    expect(noToken.status).toBe(401);

    const asAdmin = await request(app)
      .get(`/api/tenants/${restaurantA}/export`)
      .set(auth(tokenA));
    expect(asAdmin.status).toBe(403);

    const res = await request(app)
      .get(`/api/tenants/${restaurantA}/export`)
      .set(auth(operatorToken));
    expect(res.status).toBe(200);
    expect(res.body.restaurant_id).toBe(restaurantA);
    expect(res.body.tables.restaurants[0].id).toBe(restaurantA);
    expect(res.body.tables.staff.every((row) => row.restaurant_id === restaurantA)).toBe(true);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(restaurantB);
    expect(text).not.toContain(PHONE_B);

    const audit = await pool.query(
      `SELECT actor_role, details FROM audit_log
        WHERE restaurant_id = $1 AND action = 'tenant.exported'
        ORDER BY created_at DESC LIMIT 1`,
      [restaurantA]
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].actor_role).toBe("platform_operator");
    expect(audit.rows[0].details.platform_operator_id).toBe(operatorId);

    const badId = await request(app)
      .get("/api/tenants/not-a-uuid/export")
      .set(auth(operatorToken));
    expect(badId.status).toBe(400);
  });
});

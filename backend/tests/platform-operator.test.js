"use strict";

/**
 * Phase 4, item 2: platform operator role.
 *
 * - signs in on /api/platform/login with a token that has no restaurant_id;
 * - impersonates one staff member for 15 minutes, with an audit row;
 * - exports one tenant's data, with an audit row;
 * - a normal restaurant admin gets 403, and a platform token cannot act as a
 *   restaurant user.
 */

const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const { jwtSecret } = require("../src/config");

const pool = adminPool;

const SECRET = "test-provision-secret";
const OPERATOR_PHONE = "0500000088";
const OPERATOR_PASSWORD = "Operator@1234";
const PHONE_A = "0500000087";
const PHONE_B = "0500000086";
const PASSWORD = "Password@1234";

let operatorId;
let restaurantA;
let restaurantB;
let tokenA;
let operatorToken;

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function provision(name, phone) {
  const res = await request(app)
    .post("/api/tenants")
    .set("x-tenant-provision-secret", SECRET)
    .send({ name, adminName: `${name} Admin`, adminPhone: phone, adminPassword: PASSWORD });
  expect(res.status).toBe(201);
  return res.body.restaurant_id;
}

beforeAll(async () => {
  process.env.TENANT_PROVISION_SECRET = SECRET;

  const hash = await bcrypt.hash(OPERATOR_PASSWORD, 10);
  const op = await pool.query(
    `INSERT INTO platform_operators (name, phone, password_hash)
     VALUES ('Support One', $1, $2)
     ON CONFLICT (phone) DO UPDATE
       SET password_hash = EXCLUDED.password_hash, is_active = TRUE
     RETURNING id`,
    [OPERATOR_PHONE, hash]
  );
  operatorId = op.rows[0].id;

  restaurantA = await provision("Platform Tenant A", PHONE_A);
  restaurantB = await provision("Platform Tenant B", PHONE_B);

  const login = await request(app)
    .post("/api/auth/login")
    .send({ restaurant_id: restaurantA, phone: PHONE_A, password: PASSWORD });
  expect(login.status).toBe(200);
  tokenA = login.body.access_token;
});

afterAll(async () => {
  for (const id of [restaurantA, restaurantB].filter(Boolean)) {
    await pool.query("DELETE FROM restaurants WHERE id = $1", [id]).catch(() => {});
  }
  if (operatorId) {
    await pool.query("DELETE FROM platform_operators WHERE id = $1", [operatorId]).catch(() => {});
  }
  await pool.end();
});

describe("platform operator", () => {
  it("logs in with a platform token that has no restaurant_id", async () => {
    const bad = await request(app)
      .post("/api/platform/login")
      .send({ phone: OPERATOR_PHONE, password: "wrong-password" });
    expect(bad.status).toBe(401);

    const res = await request(app)
      .post("/api/platform/login")
      .send({ phone: OPERATOR_PHONE, password: OPERATOR_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.operator.id).toBe(operatorId);
    expect(res.body.expires_in).toBe(3600);

    const payload = jwt.verify(res.body.access_token, jwtSecret);
    expect(payload.role).toBe("platform_operator");
    expect(payload.restaurant_id).toBeUndefined();
    operatorToken = res.body.access_token;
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

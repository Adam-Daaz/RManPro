"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const {
  createOperatorToken,
  deletePlatformOperator,
  provisionTenant,
} = require("./helpers/platform-operator");

const pool = adminPool;

afterAll(async () => {
  await pool.end();
});

describe("tenant onboarding", () => {
  let restaurantId;
  let adminId;
  let operator;
  let operatorToken;

  beforeAll(async () => {
    const created = await createOperatorToken(app, { phone: "0500000079", name: "Onboard Operator" });
    operator = created.operator;
    operatorToken = created.token;
  });

  afterAll(async () => {
    if (restaurantId) {
      await pool.query("DELETE FROM audit_log WHERE restaurant_id = $1", [restaurantId]).catch(() => {});
      await pool.query("DELETE FROM staff WHERE restaurant_id = $1", [restaurantId]).catch(() => {});
      await pool.query("DELETE FROM restaurants WHERE id = $1", [restaurantId]).catch(() => {});
    }
    await deletePlatformOperator(operator && operator.id);
  });

  it("rejects a request without a platform token or with the old shared secret", async () => {
    const body = { name: "X", adminName: "A", adminPhone: "0500000099", adminPassword: "Password@1234" };
    const none = await request(app).post("/api/tenants").send(body);
    expect(none.status).toBe(401);
    const oldSecret = await request(app)
      .post("/api/tenants")
      .set("x-tenant-provision-secret", "test-provision-secret")
      .send(body);
    expect(oldSecret.status).toBe(401);
  });

  it("provisions a tenant and an admin with a platform token", async () => {
    const res = await provisionTenant(app, operatorToken, {
      name: "Onboard Cafe",
      adminName: "Onboard Admin",
      adminPhone: "0500000099",
      adminPassword: "Password@1234",
    });
    expect(res.status).toBe(201);
    restaurantId = res.body.restaurant_id;
    adminId = res.body.admin_id;
    expect(restaurantId).toBeTruthy();
    expect(adminId).toBeTruthy();

    const audit = await pool.query(
      `SELECT actor_role, action FROM audit_log
        WHERE restaurant_id = $1 AND action = 'tenant.provisioned'`,
      [restaurantId]
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].actor_role).toBe("platform_operator");
  });

  it("allows the new admin to log in", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({ restaurant_id: restaurantId, phone: "0500000099", password: "Password@1234" });
    expect(res.status).toBe(200);
    expect(res.body.user.restaurant_id).toBe(restaurantId);
  });
});

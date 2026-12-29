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
let operator;
let operatorToken;
let restaurantId;
const adminPhone = "05" + String(Date.now()).slice(-8);

beforeAll(async () => {
  const created = await createOperatorToken(app, {
    phone: "0500000081",
    name: "Subscription Operator",
  });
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
  await pool.end();
});

describe("manual subscription tracking (Phase 19)", () => {
  it("defaults to trial/active and lets the platform operator set plan, status and expiry", async () => {
    const res = await provisionTenant(app, operatorToken, {
      name: "Subscription Cafe",
      adminName: "Subscription Admin",
      adminPhone,
      adminPassword: "Password@1234",
    });
    expect(res.status).toBe(201);
    restaurantId = res.body.restaurant_id;

    const initial = await request(app)
      .get(`/api/platform/tenants/${restaurantId}/subscription`)
      .set("Authorization", `Bearer ${operatorToken}`);
    expect(initial.status).toBe(200);
    expect(initial.body).toMatchObject({
      restaurant_id: restaurantId,
      plan: "trial",
      status: "active",
      expires_at: null,
    });

    const updated = await request(app)
      .put(`/api/platform/tenants/${restaurantId}/subscription`)
      .set("Authorization", `Bearer ${operatorToken}`)
      .send({ plan: "pro", status: "active", expires_at: "2027-01-01T00:00:00.000Z" });
    expect(updated.status).toBe(200);
    expect(updated.body.plan).toBe("pro");
    expect(updated.body.status).toBe("active");
    expect(new Date(updated.body.expires_at).toISOString()).toBe("2027-01-01T00:00:00.000Z");

    const partial = await request(app)
      .put(`/api/platform/tenants/${restaurantId}/subscription`)
      .set("Authorization", `Bearer ${operatorToken}`)
      .send({ status: "past_due" });
    expect(partial.status).toBe(200);
    expect(partial.body.plan).toBe("pro");
    expect(partial.body.status).toBe("past_due");

    const audit = await pool.query(
      `SELECT action FROM audit_log WHERE restaurant_id = $1 AND action = 'tenant.subscription_updated'`,
      [restaurantId]
    );
    expect(audit.rows).toHaveLength(2);

    // The tenant admin sees the same state on the read-only settings endpoint.
    const login = await request(app)
      .post("/api/auth/login")
      .send({ restaurant_id: restaurantId, phone: adminPhone, password: "Password@1234" });
    expect(login.status).toBe(200);
    const mine = await request(app)
      .get("/api/settings/subscription")
      .set("Authorization", `Bearer ${login.body.access_token}`);
    expect(mine.status).toBe(200);
    expect(mine.body).toMatchObject({ plan: "pro", status: "past_due" });
  });

  it("validates input and requires the platform operator token", async () => {
    const noToken = await request(app).get(`/api/platform/tenants/${restaurantId}/subscription`);
    expect(noToken.status).toBe(401);

    const badId = await request(app)
      .get("/api/platform/tenants/not-a-uuid/subscription")
      .set("Authorization", `Bearer ${operatorToken}`);
    expect(badId.status).toBe(400);

    const missing = await request(app)
      .get("/api/platform/tenants/00000000-0000-0000-0000-000000000000/subscription")
      .set("Authorization", `Bearer ${operatorToken}`);
    expect(missing.status).toBe(404);

    const empty = await request(app)
      .put(`/api/platform/tenants/${restaurantId}/subscription`)
      .set("Authorization", `Bearer ${operatorToken}`)
      .send({});
    expect(empty.status).toBe(400);

    const badDate = await request(app)
      .put(`/api/platform/tenants/${restaurantId}/subscription`)
      .set("Authorization", `Bearer ${operatorToken}`)
      .send({ expires_at: "not-a-date" });
    expect(badDate.status).toBe(400);
  });
});

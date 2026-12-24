"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool;

const SECRET = "test-provision-secret";

beforeAll(() => {
  process.env.TENANT_PROVISION_SECRET = SECRET;
});

afterAll(async () => {
  await pool.end();
});

describe("support impersonation", () => {
  let restaurantId;
  let adminId;

  beforeAll(async () => {
    const res = await request(app)
      .post("/api/tenants")
      .set("x-tenant-provision-secret", SECRET)
      .send({ name: "Impersonate Cafe", adminName: "Imp Admin", adminPhone: "0500000098", adminPassword: "Password@1234" });
    restaurantId = res.body.restaurant_id;
    adminId = res.body.admin_id;
  });

  afterAll(async () => {
    if (restaurantId) {
      await pool.query("DELETE FROM audit_log WHERE restaurant_id = $1", [restaurantId]);
      await pool.query("DELETE FROM refresh_tokens WHERE restaurant_id = $1", [restaurantId]);
      await pool.query("DELETE FROM staff WHERE restaurant_id = $1", [restaurantId]);
      await pool.query("DELETE FROM restaurants WHERE id = $1", [restaurantId]);
    }
  });

  it("rejects impersonation without secret", async () => {
    const res = await request(app).post("/api/auth/impersonate").send({ restaurant_id: restaurantId });
    expect(res.status).toBe(401);
  });

  it("impersonates an admin and records audit", async () => {
    const res = await request(app)
      .post("/api/auth/impersonate")
      .set("x-tenant-provision-secret", SECRET)
      .send({ restaurant_id: restaurantId });
    expect(res.status).toBe(200);
    const token = res.body.access_token;
    const me = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.restaurant_id).toBe(restaurantId);

    const audit = await pool.query(
      "SELECT count(*)::int AS c FROM audit_log WHERE restaurant_id = $1 AND action = 'auth.impersonated'",
      [restaurantId]
    );
    expect(audit.rows[0].c).toBe(1);
  });
});

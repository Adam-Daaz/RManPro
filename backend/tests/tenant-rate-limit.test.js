"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool;

const {
  createOperatorToken,
  deletePlatformOperator,
  provisionTenant,
} = require("./helpers/platform-operator");

let operator;
let operatorToken;

beforeAll(async () => {
  process.env.TENANT_RATE_LIMIT_MAX = "2";
  const created = await createOperatorToken(app, { phone: "0500000074", name: "Rate Operator" });
  operator = created.operator;
  operatorToken = created.token;
});

afterAll(async () => {
  await deletePlatformOperator(operator && operator.id);
  await pool.end();
});

describe("tenant rate limit", () => {
  let token;
  let restaurantId;

  beforeAll(async () => {
    const res = await provisionTenant(app, operatorToken, {
      name: "Rate Cafe",
      adminName: "Rate Admin",
      adminPhone: "0500000097",
      adminPassword: "Password@1234",
    });
    restaurantId = res.body.restaurant_id;
    const login = await request(app)
      .post("/api/auth/login")
      .send({ restaurant_id: restaurantId, phone: "0500000097", password: "Password@1234" });
    token = login.body.access_token;
  });

  afterAll(async () => {
    if (restaurantId) {
      await pool.query("DELETE FROM refresh_tokens WHERE restaurant_id = $1", [restaurantId]);
      await pool.query("DELETE FROM staff WHERE restaurant_id = $1", [restaurantId]);
      await pool.query("DELETE FROM audit_log WHERE restaurant_id = $1", [restaurantId]);
      await pool.query("DELETE FROM restaurants WHERE id = $1", [restaurantId]);
    }
  });

  it("returns 429 after the tenant limit is exceeded", async () => {
    await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    const res = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(429);
    expect(res.headers["retry-after"]).toBeTruthy();
  });

  it("stores the counter in the database and honors a per-tenant quota", async () => {
    // Start a fresh window for this tenant: the count is durable in the table.
    await pool.query("DELETE FROM tenant_rate_buckets WHERE restaurant_id = $1", [restaurantId]);
    await pool.query(
      `INSERT INTO tenant_quotas (restaurant_id, requests_per_window)
       VALUES ($1, 3)
       ON CONFLICT (restaurant_id) DO UPDATE SET requests_per_window = EXCLUDED.requests_per_window`,
      [restaurantId]
    );

    for (let i = 0; i < 3; i++) {
      const ok = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
      expect(ok.status).toBe(200);
    }
    const blocked = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(blocked.status).toBe(429);

    const bucket = await pool.query(
      "SELECT count, window_ms FROM tenant_rate_buckets WHERE restaurant_id = $1 ORDER BY window_start DESC LIMIT 1",
      [restaurantId]
    );
    expect(bucket.rows).toHaveLength(1);
    expect(bucket.rows[0].count).toBe(4);
    expect(bucket.rows[0].window_ms).toBe(15 * 60 * 1000);
  });
});

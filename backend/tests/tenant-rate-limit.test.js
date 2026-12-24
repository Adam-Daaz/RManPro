"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool;

const SECRET = "test-provision-secret";

beforeAll(() => {
  process.env.TENANT_PROVISION_SECRET = SECRET;
  process.env.TENANT_RATE_LIMIT_MAX = "2";
});

afterAll(async () => {
  await pool.end();
});

describe("tenant rate limit", () => {
  let token;
  let restaurantId;

  beforeAll(async () => {
    const res = await request(app)
      .post("/api/tenants")
      .set("x-tenant-provision-secret", SECRET)
      .send({ name: "Rate Cafe", adminName: "Rate Admin", adminPhone: "0500000097", adminPassword: "Password@1234" });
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
      await pool.query("DELETE FROM restaurants WHERE id = $1", [restaurantId]);
    }
  });

  it("returns 429 after the tenant limit is exceeded", async () => {
    await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    const res = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(429);
  });
});

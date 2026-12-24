"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool;
const { purgeArchivedTenants } = require("../scripts/purge-archived-tenants");

const SECRET = "test-provision-secret";

beforeAll(() => {
  process.env.TENANT_PROVISION_SECRET = SECRET;
});

afterAll(async () => {
  await pool.end();
});

describe("tenant archive lifecycle", () => {
  let restaurantId;
  let token;

  beforeAll(async () => {
    const res = await request(app)
      .post("/api/tenants")
      .set("x-tenant-provision-secret", SECRET)
      .send({ name: "Archive Cafe", adminName: "Archive Admin", adminPhone: "0500000094", adminPassword: "Password@1234" });
    restaurantId = res.body.restaurant_id;
    const login = await request(app)
      .post("/api/auth/login")
      .send({ restaurant_id: restaurantId, phone: "0500000094", password: "Password@1234" });
    token = login.body.access_token;
  });

  afterAll(async () => {
    await pool.query("DELETE FROM refresh_tokens WHERE restaurant_id = $1", [restaurantId]).catch(() => {});
    await pool.query("DELETE FROM staff WHERE restaurant_id = $1", [restaurantId]).catch(() => {});
    await pool.query("DELETE FROM restaurants WHERE id = $1", [restaurantId]).catch(() => {});
  });

  it("archives a tenant and blocks login", async () => {
    const res = await request(app)
      .post(`/api/tenants/${restaurantId}/archive`)
      .set("x-tenant-provision-secret", SECRET);
    expect(res.status).toBe(200);

    const login = await request(app)
      .post("/api/auth/login")
      .send({ restaurant_id: restaurantId, phone: "0500000094", password: "Password@1234" });
    expect(login.status).toBe(403);
  });

  it("restores a tenant and allows login", async () => {
    const res = await request(app)
      .post(`/api/tenants/${restaurantId}/restore`)
      .set("x-tenant-provision-secret", SECRET);
    expect(res.status).toBe(200);

    const login = await request(app)
      .post("/api/auth/login")
      .send({ restaurant_id: restaurantId, phone: "0500000094", password: "Password@1234" });
    expect(login.status).toBe(200);
  });

  it("purges a tenant archived beyond retention", async () => {
    await request(app).post(`/api/tenants/${restaurantId}/archive`).set("x-tenant-provision-secret", SECRET);
    await pool.query("UPDATE restaurants SET archived_at = now() - interval '31 days' WHERE id = $1", [restaurantId]);
    const result = await purgeArchivedTenants(pool, 30);
    expect(result.purged).toBeGreaterThanOrEqual(1);
    const { rows } = await pool.query("SELECT id FROM restaurants WHERE id = $1", [restaurantId]);
    expect(rows.length).toBe(0);
  });
});

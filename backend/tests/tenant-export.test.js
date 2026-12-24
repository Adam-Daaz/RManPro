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

describe("tenant data export", () => {
  let restaurantId;

  beforeAll(async () => {
    const res = await request(app)
      .post("/api/tenants")
      .set("x-tenant-provision-secret", SECRET)
      .send({ name: "Export Cafe", adminName: "Export Admin", adminPhone: "0500000092", adminPassword: "Password@1234" });
    restaurantId = res.body.restaurant_id;
  });

  afterAll(async () => {
    await pool.query("DELETE FROM refresh_tokens WHERE restaurant_id = $1", [restaurantId]).catch(() => {});
    await pool.query("DELETE FROM staff WHERE restaurant_id = $1", [restaurantId]).catch(() => {});
    await pool.query("DELETE FROM restaurants WHERE id = $1", [restaurantId]).catch(() => {});
  });

  it("rejects export without secret", async () => {
    const res = await request(app).get(`/api/tenants/${restaurantId}/export`);
    expect(res.status).toBe(401);
  });

  it("exports tenant rows", async () => {
    const res = await request(app)
      .get(`/api/tenants/${restaurantId}/export`)
      .set("x-tenant-provision-secret", SECRET);
    expect(res.status).toBe(200);
    expect(res.body.restaurant_id).toBe(restaurantId);
    expect(Array.isArray(res.body.tables.restaurants)).toBe(true);
    expect(res.body.tables.restaurants.length).toBe(1);
    expect(Array.isArray(res.body.tables.staff)).toBe(true);
    expect(res.body.tables.staff.length).toBe(1);
  });
});
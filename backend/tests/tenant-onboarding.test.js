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

describe("tenant onboarding", () => {
  let restaurantId;
  let adminId;

  it("rejects a request without the provision secret", async () => {
    const res = await request(app).post("/api/tenants").send({ name: "X", adminName: "A", adminPhone: "0500000099", adminPassword: "Password@1234" });
    expect(res.status).toBe(401);
  });

  it("provisions a tenant and an admin", async () => {
    const res = await request(app)
      .post("/api/tenants")
      .set("x-tenant-provision-secret", SECRET)
      .send({ name: "Onboard Cafe", adminName: "Onboard Admin", adminPhone: "0500000099", adminPassword: "Password@1234" });
    expect(res.status).toBe(201);
    restaurantId = res.body.restaurant_id;
    adminId = res.body.admin_id;
    expect(restaurantId).toBeTruthy();
    expect(adminId).toBeTruthy();
  });

  it("allows the new admin to log in", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({ restaurant_id: restaurantId, phone: "0500000099", password: "Password@1234" });
    expect(res.status).toBe(200);
    expect(res.body.user.restaurant_id).toBe(restaurantId);
  });

  afterAll(async () => {
    if (restaurantId) {
      await pool.query("DELETE FROM staff WHERE restaurant_id = $1", [restaurantId]);
      await pool.query("DELETE FROM restaurants WHERE id = $1", [restaurantId]);
    }
  });
});

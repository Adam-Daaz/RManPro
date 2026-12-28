"use strict";
const request = require("supertest");
const app = require("../src/app");

describe("P23 self-serve signup", () => {
  it("is closed by default", async () => {
    const res = await request(app).post("/api/tenants/signup").send({
      name: "Test Cafe P23",
      adminName: "Admin P23",
      adminPhone: "0599999999",
      adminPassword: "Password123!",
    });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("signup_disabled");
  });

  it("rejects missing fields when enabled", async () => {
    process.env.SELF_SERVE_SIGNUP_ENABLED = "true";
    const res = await request(app).post("/api/tenants/signup").send({ name: "x" });
    expect(res.status).toBe(400);
    delete process.env.SELF_SERVE_SIGNUP_ENABLED;
  });

  it("creates a tenant and admin when enabled", async () => {
    process.env.SELF_SERVE_SIGNUP_ENABLED = "true";
    const res = await request(app).post("/api/tenants/signup").send({
      name: "Test Cafe P23",
      adminName: "Admin P23",
      adminPhone: "0599999999",
      adminPassword: "Password123!",
    });
    expect(res.status).toBe(201);
    expect(res.body).toHaveProperty("restaurant_id");
    expect(res.body).toHaveProperty("admin_id");
    delete process.env.SELF_SERVE_SIGNUP_ENABLED;
  });
});

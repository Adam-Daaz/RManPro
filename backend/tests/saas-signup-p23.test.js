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

  it("rejects a password shorter than 8 characters when enabled", async () => {
    process.env.SELF_SERVE_SIGNUP_ENABLED = "true";
    const res = await request(app).post("/api/tenants/signup").send({
      name: "Test Cafe P23",
      adminName: "Admin P23",
      adminPhone: `05${String(Date.now()).slice(-8)}`,
      adminPassword: "short12",
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
    delete process.env.SELF_SERVE_SIGNUP_ENABLED;
  });

  it("creates a tenant and admin when enabled", async () => {
    process.env.SELF_SERVE_SIGNUP_ENABLED = "true";
    const adminPhone = `05${String(Date.now()).slice(-8)}`;
    const res = await request(app).post("/api/tenants/signup").send({
      name: "Test Cafe P23",
      adminName: "Admin P23",
      adminPhone,
      adminPassword: "Password123!",
    });
    expect(res.status).toBe(201);
    expect(res.body).toHaveProperty("restaurant_id");
    expect(res.body).toHaveProperty("admin_id");

    // The same phone cannot be used again for another tenant.
    const duplicate = await request(app).post("/api/tenants/signup").send({
      name: "Test Cafe P23 Again",
      adminName: "Admin P23 Again",
      adminPhone,
      adminPassword: "Password123!",
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe("phone_in_use");
    delete process.env.SELF_SERVE_SIGNUP_ENABLED;
  });
});

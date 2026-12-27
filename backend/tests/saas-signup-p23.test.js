"use strict";
const request = require("supertest");
const app = require("../src/app");

describe("P23 self-serve signup", () => {
  it("creates a tenant and admin", async () => {
    const res = await request(app).post("/api/tenants/signup").send({
      name: "Test Cafe P23",
      adminName: "Admin P23",
      adminPhone: "0599999999",
      adminPassword: "Password123!",
    });
    expect(res.status).toBe(201);
    expect(res.body).toHaveProperty("restaurant_id");
    expect(res.body).toHaveProperty("admin_id");
  });

  it("rejects missing fields", async () => {
    const res = await request(app).post("/api/tenants/signup").send({ name: "x" });
    expect(res.status).toBe(400);
  });
});

"use strict";
const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool;

const RESTAURANT = "a0000000-0000-0000-0000-000000000001";

let adminToken;
beforeAll(async () => {
  const login = await request(app).post("/api/auth/login").send({ phone: "0501111111", password: "Admin@1234" });
  adminToken = login.body.access_token;
});

describe("P21 schedule suggest", () => {
  it("returns a forecast with days and suggested staff", async () => {
    const res = await request(app)
      .get("/api/staff/schedule/suggest?from=2026-01-01&to=2026-01-02")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.days)).toBe(true);
    expect(res.body.days.length).toBe(2);
    expect(res.body.days[0]).toHaveProperty("suggested_staff_hours");
    expect(Array.isArray(res.body.days[0].hours)).toBe(true);
  });

  it("rejects missing range", async () => {
    const res = await request(app).get("/api/staff/schedule/suggest").set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(400);
  });
});

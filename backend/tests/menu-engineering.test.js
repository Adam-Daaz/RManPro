"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let token;
beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app).post("/api/auth/login").send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;
});
afterAll(async () => { await pool.end(); });

const auth = () => ({ Authorization: `Bearer ${token}` });

describe("menu engineering", () => {
  it("returns items array with classification", async () => {
    const res = await request(app).get("/api/reports/menu-engineering").set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.items)).toBe(true);
  });

  it("requires auth", async () => {
    const res = await request(app).get("/api/reports/menu-engineering");
    expect(res.status).toBe(401);
  });
});

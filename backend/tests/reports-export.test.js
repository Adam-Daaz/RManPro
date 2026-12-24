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

afterAll(async () => {
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

describe("reports export", () => {
  it("exports orders CSV", async () => {
    const res = await request(app).get("/api/reports/export?report=orders").set(auth());
    expect(res.status).toBe(200);
    expect(res.text).toContain("id,order_type");
  });

  it("rejects unknown report", async () => {
    const res = await request(app).get("/api/reports/export?report=nope").set(auth());
    expect(res.status).toBe(400);
  });
});
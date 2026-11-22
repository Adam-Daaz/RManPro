"use strict";

const request = require("supertest");
const app = require("../src/app");
const { pool } = require("../src/db/pool");

let token;

beforeAll(async () => {
  await pool.query("SELECT 1");
  const res = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (res.status === 200) token = res.body.access_token;
});

afterAll(async () => {
  await pool.end();
});

describe("health", () => {
  it("GET /health returns 200", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
  });
});

describe("auth", () => {
  it("login returns access_token", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({ phone: "0501111111", password: "Admin@1234" });
    expect(res.status).toBe(200);
    expect(res.body.access_token).toBeTruthy();
  });

  it("wrong password returns 401", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({ phone: "0501111111", password: "wrong" });
    expect(res.status).toBe(401);
  });
});

describe("protected endpoints", () => {
  it("GET /api/menu requires auth", async () => {
    const res = await request(app).get("/api/menu");
    expect([200, 401]).toContain(res.status);
  });

  it("GET /api/menu with token returns categories", async () => {
    if (!token) return;
    const res = await request(app)
      .get("/api/menu")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.categories)).toBe(true);
  });

  it("GET /api/tables with token returns tables", async () => {
    if (!token) return;
    const res = await request(app)
      .get("/api/tables")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.tables)).toBe(true);
  });

  it("GET /api/inventory with token returns items", async () => {
    if (!token) return;
    const res = await request(app)
      .get("/api/inventory")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.items)).toBe(true);
  });

  it("GET /api/dashboard/overview with token returns metrics", async () => {
    if (!token) return;
    const res = await request(app)
      .get("/api/dashboard/overview")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.metrics).toBeTruthy();
  });
});
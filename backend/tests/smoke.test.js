"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let token;

beforeAll(async () => {
  await pool.query("SELECT 1");
  const res = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (res.status !== 200) throw new Error("login failed: " + res.status);
  token = res.body.access_token;
});

afterAll(async () => {
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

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
  it("GET /api/menu without token returns 401", async () => {
    const res = await request(app).get("/api/menu");
    expect(res.status).toBe(401);
  });

  for (const [path, key] of [
    ["/api/menu", "categories"],
    ["/api/tables", "tables"],
  ]) {
    it(`GET ${path} with token returns ${key}`, async () => {
      const res = await request(app).get(path).set(auth());
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body[key])).toBe(true);
    });
  }

  it("GET /api/inventory with token returns items", async () => {
    const res = await request(app).get("/api/inventory").set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.items)).toBe(true);
  });

  it("GET /api/dashboard/overview with token returns metrics", async () => {
    const res = await request(app).get("/api/dashboard/overview").set(auth());
    expect(res.status).toBe(200);
    expect(res.body.metrics).toBeTruthy();
  });

  it("POST /api/print/jobs creates a queued job", async () => {
    const res = await request(app)
      .post("/api/print/jobs")
      .set(auth())
      .send({ type: "receipt", station: "cashier", payload: { foo: "bar" } });
    expect(res.status).toBe(201);
    expect(res.body.print_job.status).toBe("queued");
  });
});
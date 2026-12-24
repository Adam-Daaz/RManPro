"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let token;

beforeAll(async () => {
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;
});

afterAll(async () => {
  await pool.end();
});

describe("demo mode", () => {
  it("reports the demo flag without a session", async () => {
    const res = await request(app).get("/api/demo/status");
    expect(res.status).toBe(200);
    expect(typeof res.body.demo_mode).toBe("boolean");
  });

  it("refuses to wipe when demo mode is off", async () => {
    const res = await request(app)
      .post("/api/demo/wipe")
      .set({ Authorization: `Bearer ${token}` })
      .send({ scopes: ["orders"] });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("demo_disabled");
  });

  it("requires a session", async () => {
    const res = await request(app).post("/api/demo/wipe").send({ scopes: ["orders"] });
    expect(res.status).toBe(401);
  });
});

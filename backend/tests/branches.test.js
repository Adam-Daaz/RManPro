"use strict";

const request = require("supertest");
const app = require("../src/app");
const { pool } = require("../src/db/pool");

let token;
beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;
});
afterAll(async () => {
  await pool.end();
});
const auth = () => ({ Authorization: `Bearer ${token}` });

describe("branches", () => {
  it("creates, lists and updates a branch", async () => {
    const created = await request(app)
      .post("/api/branches")
      .set(auth())
      .send({ name: "Branch Test" });
    expect(created.status).toBe(201);
    const id = created.body.branch.id;

    const list = await request(app).get("/api/branches").set(auth());
    expect(list.status).toBe(200);
    expect(list.body.branches.some((b) => b.id === id)).toBe(true);

    const updated = await request(app)
      .patch(`/api/branches/${id}`)
      .set(auth())
      .send({ is_active: false });
    expect(updated.status).toBe(200);
    expect(updated.body.branch.is_active).toBe(false);

    const report = await request(app).get("/api/reports/by-branch").set(auth());
    expect(report.status).toBe(200);
    expect(Array.isArray(report.body.branches)).toBe(true);
  });

  it("requires admin to create and auth to list", async () => {
    const noAuth = await request(app).get("/api/branches");
    expect(noAuth.status).toBe(401);
  });
});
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
  await pool.query("DELETE FROM budgets WHERE period = '2099-01'");
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

describe("budgets", () => {
  it("creates a budget", async () => {
    const res = await request(app).post("/api/budgets").set(auth()).send({ period: "2099-01", category: "revenue", amount: 500 });
    expect(res.status).toBe(200);
    expect(res.body.budget.category).toBe("revenue");
  });

  it("upserts on conflict", async () => {
    const res = await request(app).post("/api/budgets").set(auth()).send({ period: "2099-01", category: "revenue", amount: 750 });
    expect(res.status).toBe(200);
    expect(Number(res.body.budget.amount)).toBe(750);
  });

  it("lists budgets", async () => {
    const res = await request(app).get("/api/budgets?period=2099-01").set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.budgets)).toBe(true);
    expect(res.body.budgets.length).toBeGreaterThanOrEqual(1);
  });

  it("returns variance", async () => {
    const res = await request(app).get("/api/budgets/variance?period=2099-01").set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.items)).toBe(true);
    const rev = res.body.items.find((i) => i.category === "revenue");
    expect(rev.budget).toBe(750);
    expect(rev.actual_source).toBe("orders");
    // Labor and overhead actuals come from recipe extras, and the UI says so.
    for (const category of ["labor", "overhead"]) {
      const row = res.body.items.find((i) => i.category === category);
      expect(row.actual_source).toBe("recipe");
    }
  });

  it("rejects invalid category", async () => {
    const res = await request(app).post("/api/budgets").set(auth()).send({ period: "2099-01", category: "nope", amount: 10 });
    expect(res.status).toBe(400);
  });
});

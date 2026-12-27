"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool;
const { runLoadTest } = require("../scripts/load-test-rls");

const {
  createOperatorToken,
  deletePlatformOperator,
  provisionTenant,
} = require("./helpers/platform-operator");

let operator;
let operatorToken;

beforeAll(async () => {
  const created = await createOperatorToken(app, { phone: "0500000077", name: "Load Operator" });
  operator = created.operator;
  operatorToken = created.token;
});

afterAll(async () => {
  await deletePlatformOperator(operator && operator.id);
  await pool.end();
});

describe("tenant load test (RLS)", () => {
  let server;
  let baseUrl;
  let restaurantId;
  let token;

  beforeAll(async () => {
    const res = await provisionTenant(app, operatorToken, {
      name: "Load Cafe",
      adminName: "Load Admin",
      adminPhone: "0500000093",
      adminPassword: "Password@1234",
    });
    restaurantId = res.body.restaurant_id;
    const login = await request(app)
      .post("/api/auth/login")
      .send({ restaurant_id: restaurantId, phone: "0500000093", password: "Password@1234" });
    token = login.body.access_token;

    server = app.listen(0);
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    if (server) server.close();
    if (restaurantId) {
      await pool.query("DELETE FROM refresh_tokens WHERE restaurant_id = $1", [restaurantId]);
      await pool.query("DELETE FROM staff WHERE restaurant_id = $1", [restaurantId]);
      await pool.query("DELETE FROM audit_log WHERE restaurant_id = $1", [restaurantId]);
      await pool.query("DELETE FROM restaurants WHERE id = $1", [restaurantId]);
    }
  });

  it("completes requests without errors", async () => {
    const result = await runLoadTest({ baseUrl, path: "/api/auth/me", token, concurrency: 5, requests: 20 });
    expect(result.errors).toBe(0);
    expect(result.requests).toBe(20);
  });
});
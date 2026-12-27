"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool;

const {
  createOperatorToken,
  deletePlatformOperator,
  provisionTenant,
} = require("./helpers/platform-operator");

let operator;
let operatorToken;

beforeAll(async () => {
  const created = await createOperatorToken(app, { phone: "0500000072", name: "Observability Operator" });
  operator = created.operator;
  operatorToken = created.token;
});

afterAll(async () => {
  await deletePlatformOperator(operator && operator.id);
  await pool.end();
});

describe("tenant observability", () => {
  let token;
  let restaurantId;

  beforeAll(async () => {
    const res = await provisionTenant(app, operatorToken, {
      name: "Obs Cafe",
      adminName: "Obs Admin",
      adminPhone: "0500000096",
      adminPassword: "Password@1234",
    });
    restaurantId = res.body.restaurant_id;
    const login = await request(app)
      .post("/api/auth/login")
      .send({ restaurant_id: restaurantId, phone: "0500000096", password: "Password@1234" });
    token = login.body.access_token;
  });

  afterAll(async () => {
    if (restaurantId) {
      await pool.query("DELETE FROM refresh_tokens WHERE restaurant_id = $1", [restaurantId]);
      await pool.query("DELETE FROM staff WHERE restaurant_id = $1", [restaurantId]);
      await pool.query("DELETE FROM audit_log WHERE restaurant_id = $1", [restaurantId]);
      await pool.query("DELETE FROM restaurants WHERE id = $1", [restaurantId]);
    }
  });

  it("serves authenticated requests with tenant context", async () => {
    const res = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.user.restaurant_id).toBe(restaurantId);
  });
});

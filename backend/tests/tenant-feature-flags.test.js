"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool;
const { getFlag } = require("../src/services/feature-flags");

const {
  createOperatorToken,
  deletePlatformOperator,
  provisionTenant,
} = require("./helpers/platform-operator");

let operator;
let operatorToken;

beforeAll(async () => {
  const created = await createOperatorToken(app, { phone: "0500000073", name: "Flags Operator" });
  operator = created.operator;
  operatorToken = created.token;
});

afterAll(async () => {
  await deletePlatformOperator(operator && operator.id);
  await pool.end();
});

describe("tenant feature flags", () => {
  let restaurantId;
  let token;

  beforeAll(async () => {
    const res = await provisionTenant(app, operatorToken, {
      name: "Flags Cafe",
      adminName: "Flags Admin",
      adminPhone: "0500000091",
      adminPassword: "Password@1234",
    });
    restaurantId = res.body.restaurant_id;
    const login = await request(app)
      .post("/api/auth/login")
      .send({ restaurant_id: restaurantId, phone: "0500000091", password: "Password@1234" });
    token = login.body.access_token;
  });

  afterAll(async () => {
    await pool.query("DELETE FROM tenant_feature_flags WHERE restaurant_id = $1", [restaurantId]).catch(() => {});
    await pool.query("DELETE FROM refresh_tokens WHERE restaurant_id = $1", [restaurantId]).catch(() => {});
    await pool.query("DELETE FROM staff WHERE restaurant_id = $1", [restaurantId]).catch(() => {});
    await pool.query("DELETE FROM audit_log WHERE restaurant_id = $1", [restaurantId]).catch(() => {});
    await pool.query("DELETE FROM restaurants WHERE id = $1", [restaurantId]).catch(() => {});
  });

  it("defaults to false", async () => {
    const res = await request(app)
      .get("/api/feature-flags/new-checkout")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(false);
    expect(await getFlag(restaurantId, "new-checkout")).toBe(false);
  });

  it("sets and reads a flag", async () => {
    const put = await request(app)
      .put("/api/feature-flags/new-checkout")
      .set("Authorization", `Bearer ${token}`)
      .send({ enabled: true });
    expect(put.status).toBe(200);
    expect(put.body.enabled).toBe(true);

    const get = await request(app)
      .get("/api/feature-flags/new-checkout")
      .set("Authorization", `Bearer ${token}`);
    expect(get.body.enabled).toBe(true);
    expect(await getFlag(restaurantId, "new-checkout")).toBe(true);
  });
});
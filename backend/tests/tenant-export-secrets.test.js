"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const {
  createOperatorToken,
  deletePlatformOperator,
  provisionTenant,
} = require("./helpers/platform-operator");

const pool = adminPool;
const SECRET_RE = /hash|secret|token|password|pin/i;

afterAll(async () => {
  await pool.end();
});

describe("tenant export strips secrets", () => {
  let restaurantId;
  let operator;

  beforeAll(async () => {
    const created = await createOperatorToken(app, { phone: "0500000088", name: "Export Op" });
    operator = created.operator;
    const res = await provisionTenant(app, created.token, {
      name: "Export Cafe",
      adminName: "Export Admin",
      adminPhone: "0500000087",
      adminPassword: "Password@1234",
    });
    restaurantId = res.body.restaurant_id;
  });

  afterAll(async () => {
    if (restaurantId) {
      await pool.query("DELETE FROM audit_log WHERE restaurant_id = $1", [restaurantId]).catch(() => {});
      await pool.query("DELETE FROM staff WHERE restaurant_id = $1", [restaurantId]).catch(() => {});
      await pool.query("DELETE FROM restaurants WHERE id = $1", [restaurantId]).catch(() => {});
    }
    await deletePlatformOperator(operator && operator.id);
  });

  it("contains no secret columns in any table", async () => {
    await pool.query(
      "UPDATE restaurants SET settings = $1::jsonb WHERE id = $2",
      [JSON.stringify({ smtp: { host: "smtp.example.com", password_encrypted: "top-secret", username: "u" }, api_key: "nested-secret", token: "nested-token" }), restaurantId]
    );
    const op = await createOperatorToken(app, { phone: "0500000089", name: "Export Op2" });
    const res = await request(app)
      .get(`/api/tenants/${restaurantId}/export`)
      .set("Authorization", `Bearer ${op.token}`);
    expect(res.status).toBe(200);
    const data = res.body.tables;
    for (const [, rows] of Object.entries(data)) {
      for (const row of rows || []) {
        for (const key of Object.keys(row)) {
          expect(SECRET_RE.test(key)).toBe(false);
        }
        // Nested secrets inside JSON columns must also be stripped.
        const serialized = JSON.stringify(row);
        expect(serialized).not.toContain("top-secret");
        expect(serialized).not.toContain("nested-secret");
        expect(serialized).not.toContain("nested-token");
      }
    }
    await deletePlatformOperator(op.operator.id);
  });
});

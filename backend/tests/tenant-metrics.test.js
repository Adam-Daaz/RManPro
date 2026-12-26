"use strict";

/**
 * Phase 4, item 7: per-tenant metrics and alerts.
 *
 * - /api/internal/metrics is protected (secret header or platform operator);
 * - counters are kept per tenant and do not mix;
 * - 429 from the tenant rate limiter is counted for that tenant;
 * - thresholds raise alerts.
 */

const bcrypt = require("bcryptjs");
const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const { recordTenantMetric, snapshot, resetTenantMetrics } = require("../src/lib/tenant-metrics");

const pool = adminPool;
const SECRET = "test-provision-secret";
const METRICS_SECRET = "metrics-test-secret";
const PASSWORD = "Password@1234";
const PHONE_A = "0500000093";
const PHONE_B = "0500000092";
const OPERATOR_PHONE = "0500000089";
const OPERATOR_PASSWORD = "Operator@1234";

let operatorId;
let restaurantA;
let restaurantB;
let tokenA;
let tokenB;
let operatorToken;

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function provision(name, phone) {
  const res = await request(app)
    .post("/api/tenants")
    .set("x-tenant-provision-secret", SECRET)
    .send({ name, adminName: `${name} Admin`, adminPhone: phone, adminPassword: PASSWORD });
  expect(res.status).toBe(201);
  return res.body.restaurant_id;
}

beforeAll(async () => {
  process.env.TENANT_PROVISION_SECRET = SECRET;
  resetTenantMetrics();

  const hash = await bcrypt.hash(OPERATOR_PASSWORD, 10);
  const op = await pool.query(
    `INSERT INTO platform_operators (name, phone, password_hash)
     VALUES ('Metrics Operator', $1, $2)
     ON CONFLICT (phone) DO UPDATE
       SET password_hash = EXCLUDED.password_hash, is_active = TRUE
     RETURNING id`,
    [OPERATOR_PHONE, hash]
  );
  operatorId = op.rows[0].id;

  restaurantA = await provision("Metrics Tenant A", PHONE_A);
  restaurantB = await provision("Metrics Tenant B", PHONE_B);

  const loginA = await request(app)
    .post("/api/auth/login")
    .send({ restaurant_id: restaurantA, phone: PHONE_A, password: PASSWORD });
  tokenA = loginA.body.access_token;
  const loginB = await request(app)
    .post("/api/auth/login")
    .send({ restaurant_id: restaurantB, phone: PHONE_B, password: PASSWORD });
  tokenB = loginB.body.access_token;

  const opLogin = await request(app)
    .post("/api/platform/login")
    .send({ phone: OPERATOR_PHONE, password: OPERATOR_PASSWORD });
  expect(opLogin.status).toBe(200);
  operatorToken = opLogin.body.access_token;
});

afterAll(async () => {
  delete process.env.METRICS_SECRET;
  resetTenantMetrics();
  for (const id of [restaurantA, restaurantB].filter(Boolean)) {
    await pool.query("DELETE FROM tenant_quotas WHERE restaurant_id = $1", [id]).catch(() => {});
    await pool.query("DELETE FROM restaurants WHERE id = $1", [id]).catch(() => {});
  }
  if (operatorId) {
    await pool.query("DELETE FROM platform_operators WHERE id = $1", [operatorId]).catch(() => {});
  }
  await pool.end();
});

describe("per-tenant metrics", () => {
  it("rejects unauthenticated callers and restaurant tokens", async () => {
    const none = await request(app).get("/api/internal/metrics");
    expect(none.status).toBe(401);
    const staff = await request(app).get("/api/internal/metrics").set(auth(tokenA));
    expect(staff.status).toBe(403);
  });

  it("returns counts labelled per tenant without mixing them", async () => {
    resetTenantMetrics();
    for (let i = 0; i < 2; i += 1) {
      expect((await request(app).get("/api/auth/me").set(auth(tokenA))).status).toBe(200);
    }
    expect((await request(app).get("/api/auth/me").set(auth(tokenB))).status).toBe(200);

    const res = await request(app).get("/api/internal/metrics").set(auth(operatorToken));
    expect(res.status).toBe(200);
    expect(res.body.tenants[restaurantA].requests).toBeGreaterThanOrEqual(2);
    expect(res.body.tenants[restaurantB].requests).toBeGreaterThanOrEqual(1);
    expect(res.body.tenants[restaurantB].requests).toBeLessThan(res.body.tenants[restaurantA].requests);
    expect(res.body.tenants[restaurantA].errors_5xx).toBe(0);
    expect(typeof res.body.tenants[restaurantA].p95_ms).toBe("number");
    expect(Array.isArray(res.body.alerts)).toBe(true);
  });

  it("accepts the shared metrics secret and rejects a wrong one", async () => {
    process.env.METRICS_SECRET = METRICS_SECRET;
    try {
      const ok = await request(app).get("/api/internal/metrics").set("x-metrics-secret", METRICS_SECRET);
      expect(ok.status).toBe(200);
      expect(ok.body.thresholds).toBeDefined();
      const bad = await request(app).get("/api/internal/metrics").set("x-metrics-secret", "wrong");
      expect(bad.status).toBe(401);
    } finally {
      delete process.env.METRICS_SECRET;
    }
  });

  it("counts a 429 against the limited tenant only", async () => {
    const put = await request(app)
      .put(`/api/platform/tenants/${restaurantB}/quota`)
      .set(auth(operatorToken))
      .send({ requests_per_window: 1 });
    expect(put.status).toBe(200);
    await pool.query("DELETE FROM tenant_rate_buckets WHERE restaurant_id = $1", [restaurantB]);

    resetTenantMetrics();
    expect((await request(app).get("/api/auth/me").set(auth(tokenB))).status).toBe(200);
    expect((await request(app).get("/api/auth/me").set(auth(tokenB))).status).toBe(429);
    expect((await request(app).get("/api/auth/me").set(auth(tokenA))).status).toBe(200);

    const res = await request(app).get("/api/internal/metrics").set(auth(operatorToken));
    expect(res.status).toBe(200);
    expect(res.body.tenants[restaurantB].rate_limited).toBeGreaterThanOrEqual(1);
    expect(res.body.tenants[restaurantA].rate_limited).toBe(0);

    await pool.query("DELETE FROM tenant_quotas WHERE restaurant_id = $1", [restaurantB]);
  });

  it("raises alerts when the thresholds are crossed", () => {
    const saved = { ...process.env };
    process.env.METRICS_MIN_REQUESTS = "5";
    process.env.METRICS_5XX_RATE_THRESHOLD = "0.1";
    process.env.METRICS_P95_MS_THRESHOLD = "100";
    process.env.METRICS_429_THRESHOLD = "2";
    try {
      resetTenantMetrics();
      for (let i = 0; i < 4; i += 1) {
        recordTenantMetric({ tenantId: "tenant-bad", statusCode: 500, durationMs: 200 });
      }
      recordTenantMetric({ tenantId: "tenant-bad", statusCode: 200, durationMs: 10 });
      for (let i = 0; i < 3; i += 1) {
        recordTenantMetric({ tenantId: "tenant-bad", statusCode: 429, durationMs: 5 });
      }
      recordTenantMetric({ tenantId: "tenant-good", statusCode: 200, durationMs: 5 });

      const snap = snapshot();
      const kinds = snap.alerts.filter((a) => a.tenant_id === "tenant-bad").map((a) => a.kind).sort();
      expect(kinds).toEqual(["frequent_429", "high_5xx_rate", "high_p95_ms"]);
      expect(snap.alerts.some((a) => a.tenant_id === "tenant-good")).toBe(false);
      expect(snap.tenants["tenant-bad"].error_rate_5xx).toBeCloseTo(4 / 8, 4);
    } finally {
      for (const key of Object.keys(process.env)) {
        if (!(key in saved)) delete process.env[key];
      }
      Object.assign(process.env, saved);
      resetTenantMetrics();
    }
  });
});

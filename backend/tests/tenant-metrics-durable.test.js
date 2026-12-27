"use strict";

/**
 * Phase 5 item 4: durable per-tenant metrics.
 *
 * - flush writes minute windows with atomic increments (multi-instance safe);
 * - a restart (memory reset) reads the same totals from the database;
 * - RLS hides other tenants' rows from rman_app;
 * - p95 comes from the histogram buckets;
 * - metric alerts are logged once per cooldown in alert_log;
 * - pruning removes windows older than METRICS_RETENTION_DAYS.
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const poolApp = require("../src/db/pool").pool;
const { runWithTenant } = require("../src/db/tenant-context");
const errorLog = require("../src/lib/error-log");
const {
  recordTenantMetric,
  resetTenantMetrics,
  p95OfBuckets,
  bucketIndex,
  BUCKET_COUNT,
} = require("../src/lib/tenant-metrics");
const { flushMetrics, windowStartOf, parseWindow } = require("../src/services/metrics-flusher");
const {
  createOperatorToken,
  deletePlatformOperator,
  provisionTenant,
} = require("./helpers/platform-operator");

const pool = adminPool;
const PASSWORD = "Password@1234";
const PHONE_A = "0500000193";
const PHONE_B = "0500000192";
const OPERATOR_PHONE = "0500000189";
// Keep the fixture inside the 15-minute API window whenever the suite runs.
const FIXED_NOW = Math.floor(Date.now() / 60000) * 60000 + 10000;

let operatorId;
let restaurantA;
let restaurantB;
let operatorToken;

const auth = (token) => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  resetTenantMetrics();
  const created = await createOperatorToken(app, {
    phone: OPERATOR_PHONE,
    name: "Durable Metrics Operator",
  });
  operatorId = created.operator.id;
  operatorToken = created.token;

  const a = await provisionTenant(app, operatorToken, {
    name: "Durable Metrics A",
    adminName: "Durable A Admin",
    adminPhone: PHONE_A,
    adminPassword: PASSWORD,
  });
  expect(a.status).toBe(201);
  restaurantA = a.body.restaurant_id;
  const b = await provisionTenant(app, operatorToken, {
    name: "Durable Metrics B",
    adminName: "Durable B Admin",
    adminPhone: PHONE_B,
    adminPassword: PASSWORD,
  });
  expect(b.status).toBe(201);
  restaurantB = b.body.restaurant_id;
});

afterAll(async () => {
  resetTenantMetrics();
  for (const id of [restaurantA, restaurantB].filter(Boolean)) {
    await pool.query("DELETE FROM tenant_quotas WHERE restaurant_id = $1", [id]).catch(() => {});
    await pool.query("DELETE FROM audit_log WHERE restaurant_id = $1", [id]).catch(() => {});
    await pool.query("DELETE FROM tenant_metrics_windows WHERE restaurant_id = $1", [id]).catch(() => {});
    await pool.query("DELETE FROM alert_log WHERE restaurant_id = $1", [id]).catch(() => {});
    await pool.query("DELETE FROM restaurants WHERE id = $1", [id]).catch(() => {});
  }
  await deletePlatformOperator(operatorId);
  await pool.end();
});

beforeEach(async () => {
  resetTenantMetrics();
  for (const id of [restaurantA, restaurantB]) {
    await pool.query("DELETE FROM tenant_metrics_windows WHERE restaurant_id = $1", [id]);
    await pool.query("DELETE FROM alert_log WHERE restaurant_id = $1", [id]);
  }
});

describe("durable tenant metrics", () => {
  it("flushes counters and histogram buckets into one minute window", async () => {
    recordTenantMetric({ tenantId: restaurantA, statusCode: 200, durationMs: 10 });
    recordTenantMetric({ tenantId: restaurantA, statusCode: 500, durationMs: 200 });
    recordTenantMetric({ tenantId: restaurantA, statusCode: 429, durationMs: 3000 });
    recordTenantMetric({ tenantId: "unknown", statusCode: 200, durationMs: 5 });

    const flushed = await flushMetrics({ nowMs: FIXED_NOW });
    expect(flushed.flushed).toBe(1);

    const row = await pool.query(
      `SELECT requests::int, errors_5xx::int, rate_limited::int, b0::int, b1::int, b5::int, b9::int
         FROM tenant_metrics_windows
        WHERE restaurant_id = $1 AND window_start = $2::timestamptz`,
      [restaurantA, windowStartOf(FIXED_NOW).toISOString()]
    );
    expect(row.rows).toHaveLength(1);
    expect(row.rows[0].requests).toBe(3);
    expect(row.rows[0].errors_5xx).toBe(1);
    expect(row.rows[0].rate_limited).toBe(1);
    expect(row.rows[0].b1).toBe(1); // 10ms
    expect(row.rows[0].b5).toBe(1); // 200ms
    expect(row.rows[0].b9).toBe(1); // 3000ms
  });

  it("adds counters from two flushes into the same window (multiple instances)", async () => {
    recordTenantMetric({ tenantId: restaurantA, statusCode: 200, durationMs: 5 });
    recordTenantMetric({ tenantId: restaurantA, statusCode: 200, durationMs: 5 });
    await flushMetrics({ nowMs: FIXED_NOW });

    recordTenantMetric({ tenantId: restaurantA, statusCode: 500, durationMs: 60 });
    await flushMetrics({ nowMs: FIXED_NOW + 5000 });

    const row = await pool.query(
      `SELECT requests::int, errors_5xx::int FROM tenant_metrics_windows
        WHERE restaurant_id = $1 AND window_start = $2::timestamptz`,
      [restaurantA, windowStartOf(FIXED_NOW).toISOString()]
    );
    expect(row.rows[0].requests).toBe(3);
    expect(row.rows[0].errors_5xx).toBe(1);
  });

  it("keeps totals after a restart by reading the window from the database", async () => {
    recordTenantMetric({ tenantId: restaurantA, statusCode: 200, durationMs: 5 });
    recordTenantMetric({ tenantId: restaurantA, statusCode: 500, durationMs: 5 });
    await flushMetrics({ nowMs: FIXED_NOW });
    resetTenantMetrics(); // simulated restart: memory is empty

    const res = await request(app)
      .get("/api/internal/metrics?window=15m")
      .set(auth(operatorToken));
    expect(res.status).toBe(200);
    expect(res.body.tenants[restaurantA].requests).toBe(2);
    expect(res.body.tenants[restaurantA].errors_5xx).toBe(1);
    expect(res.body.tenants[restaurantB]).toBeUndefined();
    expect(res.body.window_ms).toBe(15 * 60 * 1000);
    expect(Array.isArray(res.body.alerts)).toBe(true);
  });

  it("isolates metric rows with RLS for rman_app", async () => {
    recordTenantMetric({ tenantId: restaurantA, statusCode: 200, durationMs: 5 });
    recordTenantMetric({ tenantId: restaurantB, statusCode: 200, durationMs: 5 });
    await flushMetrics({ nowMs: FIXED_NOW });

    const none = await poolApp.query(
      "SELECT COUNT(*)::int AS c FROM tenant_metrics_windows"
    );
    expect(none.rows[0].c).toBe(0);

    const onlyB = await runWithTenant(restaurantB, () =>
      poolApp.query("SELECT DISTINCT restaurant_id FROM tenant_metrics_windows")
    );
    expect(onlyB.rows.map((r) => r.restaurant_id)).toEqual([restaurantB]);
  });

  it("computes p95 from histogram buckets", () => {
    const buckets = new Array(BUCKET_COUNT).fill(0);
    buckets[bucketIndex(10)] = 90;
    buckets[bucketIndex(300)] = 10;
    expect(p95OfBuckets(buckets)).toBe(500);
    expect(p95OfBuckets(new Array(BUCKET_COUNT).fill(0))).toBe(0);
    expect(parseWindow("5m")).toBe(5 * 60 * 1000);
    expect(parseWindow("bogus")).toBeGreaterThan(0);
  });

  it("logs a metric alert once inside the cooldown window", async () => {
    const saved = {
      METRICS_MIN_REQUESTS: process.env.METRICS_MIN_REQUESTS,
      METRICS_5XX_RATE_THRESHOLD: process.env.METRICS_5XX_RATE_THRESHOLD,
      METRICS_P95_MS_THRESHOLD: process.env.METRICS_P95_MS_THRESHOLD,
      METRICS_ALERT_COOLDOWN_MINUTES: process.env.METRICS_ALERT_COOLDOWN_MINUTES,
    };
    process.env.METRICS_MIN_REQUESTS = "2";
    process.env.METRICS_5XX_RATE_THRESHOLD = "0.1";
    process.env.METRICS_P95_MS_THRESHOLD = "1000";
    process.env.METRICS_ALERT_COOLDOWN_MINUTES = "60";
    try {
      recordTenantMetric({ tenantId: restaurantA, statusCode: 500, durationMs: 5 });
      recordTenantMetric({ tenantId: restaurantA, statusCode: 500, durationMs: 5 });
      recordTenantMetric({ tenantId: restaurantA, statusCode: 500, durationMs: 5 });

      const first = await request(app)
        .get("/api/internal/metrics?window=15m")
        .set(auth(operatorToken));
      expect(first.status).toBe(200);
      expect(first.body.alerts.some((a) => a.kind === "high_5xx_rate" && a.tenant_id === restaurantA)).toBe(true);

      const second = await request(app)
        .get("/api/internal/metrics?window=15m")
        .set(auth(operatorToken));
      expect(second.status).toBe(200);

      const logged = await pool.query(
        `SELECT COUNT(*)::int AS c FROM alert_log
          WHERE restaurant_id = $1 AND kind = 'metrics_high_5xx_rate'`,
        [restaurantA]
      );
      expect(logged.rows[0].c).toBe(1);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("prunes metric windows older than the retention period", async () => {
    recordTenantMetric({ tenantId: restaurantA, statusCode: 200, durationMs: 5 });
    await flushMetrics({ nowMs: FIXED_NOW });
    await pool.query(
      `INSERT INTO tenant_metrics_windows (restaurant_id, window_start, requests)
       VALUES ($1, now() - interval '40 days', 1)
       ON CONFLICT (restaurant_id, window_start) DO NOTHING`,
      [restaurantA]
    );

    const result = await errorLog.prune({ days: 14, maxPerRestaurant: 500, metricsDays: 30 });
    expect(result.metrics_deleted).toBeGreaterThanOrEqual(1);

    const left = await pool.query(
      `SELECT COUNT(*)::int AS c FROM tenant_metrics_windows
        WHERE restaurant_id = $1 AND window_start < now() - interval '30 days'`,
      [restaurantA]
    );
    expect(left.rows[0].c).toBe(0);
    const recent = await pool.query(
      "SELECT COUNT(*)::int AS c FROM tenant_metrics_windows WHERE restaurant_id = $1",
      [restaurantA]
    );
    expect(recent.rows[0].c).toBe(1);
  });
});

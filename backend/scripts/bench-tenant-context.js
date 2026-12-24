"use strict";

/**
 * Stage D — Phase 12 benchmark: cost of setting the tenant on each connection.
 *
 * Design A (chosen): session `set_config('app.restaurant_id', $1, false)` on
 * checkout and clear on release, wrapped by src/db/pool.js.
 * Design B (rejected): SET LOCAL inside a transaction around every statement.
 *
 * Runs 300 sequential SELECT 1 statements per design after 20 warm-ups and
 * prints the median and p95 in milliseconds. Needs a migrated database and
 * RMAN_APP_PASSWORD (the same settings as the API).
 *
 *   DATABASE_URL=... RMAN_APP_PASSWORD=... node scripts/bench-tenant-context.js
 */

const { Pool } = require("pg");

const config = require("../src/config");
const { pool } = require("../src/db/pool");
const { runWithTenant } = require("../src/db/tenant-context");

const TENANT_ID = process.env.BENCH_RESTAURANT_ID || "a0000000-0000-0000-0000-000000000001";
const WARMUP = 20;
const RUNS = Number(process.env.BENCH_RUNS || 300);

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  const median = at(0.5);
  return { median, p95: at(0.95) };
}

async function measure(fn) {
  for (let i = 0; i < WARMUP; i++) await fn();
  const samples = [];
  for (let i = 0; i < RUNS; i++) {
    const started = process.hrtime.bigint();
    await fn();
    samples.push(Number(process.hrtime.bigint() - started) / 1e6);
  }
  return stats(samples);
}

function fmt(ms) {
  return Number(ms).toFixed(3);
}

async function main() {
  // Baseline: one raw owner connection running SELECT 1, no tenant work.
  const baselinePool = new Pool({ connectionString: config.migrateDatabaseUrl, max: 1 });
  const baselineClient = await baselinePool.connect();
  const baseline = await measure(() => baselineClient.query("SELECT 1 AS ok"));

  // Design A: the real wrapped pool with a tenant context.
  const designA = await measure(() =>
    runWithTenant(TENANT_ID, () => pool.query("SELECT 1 AS ok"))
  );

  // Design B: transaction-local setting around every statement.
  const localPool = new Pool({ connectionString: config.appDatabaseUrl, max: 1 });
  const localClient = await localPool.connect();
  const designB = await measure(async () => {
    await localClient.query("BEGIN");
    await localClient.query("SELECT set_config('app.restaurant_id', $1, true)", [TENANT_ID]);
    await localClient.query("SELECT 1 AS ok");
    await localClient.query("COMMIT");
  });

  console.log(`runs=${RUNS} warmup=${WARMUP} role=rman_app tenant=${TENANT_ID}`);
  console.log(
    `baseline: median=${fmt(baseline.median)}ms p95=${fmt(baseline.p95)}ms`
  );
  console.log(
    `design A (session set_config + reset on release): median=${fmt(designA.median)}ms ` +
      `p95=${fmt(designA.p95)}ms added_median=${fmt(designA.median - baseline.median)}ms`
  );
  console.log(
    `design B (BEGIN + SET LOCAL + COMMIT per query): median=${fmt(designB.median)}ms ` +
      `p95=${fmt(designB.p95)}ms added_median=${fmt(designB.median - baseline.median)}ms`
  );

  baselineClient.release();
  await baselinePool.end();
  localClient.release();
  await localPool.end();
  await pool.end();
}

main().catch((err) => {
  console.error("bench failed:", err.message);
  process.exitCode = 1;
});

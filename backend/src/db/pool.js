"use strict";

/**
 * اتصال PostgreSQL — تجميعة اتصالات واحدة للعملية كلها (§13).
 * لا ORM: الاستعلامات SQL مباشرة في الكونترولرز.
 *
 * Stage D — Phase 12: the API connects as `rman_app` and carries the tenant in
 * PostgreSQL session state. Every checked-out connection gets
 * `set_config('app.restaurant_id', <tenant>, false)` before its first
 * statement, and the value is cleared back to '' before the connection returns
 * to the pool. The tenant comes from AsyncLocalStorage (tenant-context.js).
 */
const { Pool } = require("pg");

const config = require("../config");
const { getTenantId } = require("./tenant-context");
const { systemPool } = require("./system-pool");

const rawPool = new Pool({
  connectionString: config.appDatabaseUrl,
  max: config.pgPoolMax,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  application_name: "rman-api",
});

// خطأ على اتصال خامل لا يجب أن يُسقط العملية (§7C — Health Check يعيد التشغيل عند الحاجة).
rawPool.on("error", (err) => {
  console.error("postgres pool error:", err.message);
});

// Clears in flight when pool.end() runs for a client checked out with connect().
const pendingClears = new Set();

async function setTenant(client, restaurantId) {
  await client.query("SELECT set_config('app.restaurant_id', $1, false)", [restaurantId || ""]);
}

async function clearTenant(client) {
  await client.query("SELECT set_config('app.restaurant_id', '', false)");
}

function clearAndRelease(client, err) {
  const done = clearTenant(client).then(
    () => client.release(err),
    (clearErr) => client.release(err || clearErr)
  );
  pendingClears.add(done);
  done.finally(() => pendingClears.delete(done));
  return done;
}

function wrapClient(client, err) {
  let released = false;
  return {
    query(text, values) {
      const start = Date.now();
      const promise = client.query(text, values);
      promise.then(
        () => logSlowQuery(text, Date.now() - start),
        () => logSlowQuery(text, Date.now() - start)
      );
      return promise;
    },
    release(releaseErr) {
      if (released) return;
      released = true;
      // The release waits for the reset query. Callers do not await release()
      // (pg's own release is synchronous); pendingClears lets end() wait too.
      clearAndRelease(client, releaseErr !== undefined ? releaseErr : err);
    },
  };
}

const SLOW_QUERY_MS = Number(process.env.SLOW_QUERY_MS) || 1000;

function logSlowQuery(text, ms) {
  if (ms < SLOW_QUERY_MS) return;
  const snippet = String(text || "").replace(/\s+/g, " ").slice(0, 200);
  console.warn(`slow query (${ms}ms): ${snippet}`);
}

async function query(text, values) {
  const client = await rawPool.connect();
  const tenant = getTenantId();
  try {
    await setTenant(client, tenant);
    const start = Date.now();
    const result = await client.query(text, values);
    logSlowQuery(text, Date.now() - start);
    return result;
  } finally {
    try {
      await clearTenant(client);
      client.release();
    } catch (clearErr) {
      // Never return a connection that still carries a tenant to the pool.
      client.release(clearErr);
    }
  }
}

async function connect() {
  const client = await rawPool.connect();
  const tenant = getTenantId();
  try {
    await setTenant(client, tenant);
  } catch (err) {
    client.release(err);
    throw err;
  }
  return wrapClient(client);
}

let endPromise = null;
async function end() {
  if (!endPromise) {
    endPromise = (async () => {
      await Promise.allSettled([...pendingClears]);
      await rawPool.end();
    })();
  }
  return endPromise;
}

const pool = {
  query,
  connect,
  end,
  on: (event, listener) => rawPool.on(event, listener),
};

/**
 * فحص صحة القاعدة لـ GET /health.
 * @returns {Promise<{latencyMs: number}>}
 */
async function checkDatabase() {
  const startedAt = process.hrtime.bigint();
  // Health check has no tenant; the system pool is the cross-tenant path.
  const result = await systemPool.query("SELECT 1 AS ok");
  const latencyMs = Number(process.hrtime.bigint() - startedAt) / 1e6;

  if (Number(result.rows[0]?.ok) !== 1) {
    throw new Error("unexpected database response");
  }
  return { latencyMs: Math.round(latencyMs) };
}

async function closePool() {
  await pool.end();
  await systemPool.end();
}

module.exports = { pool, checkDatabase, closePool };

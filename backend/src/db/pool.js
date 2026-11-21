"use strict";

/**
 * اتصال PostgreSQL — تجميعة اتصالات واحدة للعملية كلها (§13).
 * لا ORM: الاستعلامات SQL مباشرة في الكونترولرز.
 */
const { Pool } = require("pg");

 // Use default DATABASE_URL if not set (for Coolify/Docker Compose deployments)
 const defaultDatabaseUrl = "postgres://restaurant_user:local_dev_password@127.0.0.1:5432/restaurant";
 const databaseUrl = process.env.DATABASE_URL || defaultDatabaseUrl;

 const pool = new Pool({
  connectionString: databaseUrl,
  max: Number(process.env.PG_POOL_MAX || 10),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  application_name: "rman-api",
});

// خطأ على اتصال خامل لا يجب أن يُسقط العملية (§7C — Health Check يعيد التشغيل عند الحاجة).
pool.on("error", (err) => {
  console.error("postgres pool error:", err.message);
});

/**
 * فحص صحة القاعدة لـ GET /health.
 * @returns {Promise<{latencyMs: number}>}
 */
async function checkDatabase() {
  const startedAt = process.hrtime.bigint();
  const result = await pool.query("SELECT 1 AS ok");
  const latencyMs = Number(process.hrtime.bigint() - startedAt) / 1e6;

  if (Number(result.rows[0]?.ok) !== 1) {
    throw new Error("unexpected database response");
  }
  return { latencyMs: Math.round(latencyMs) };
}

async function closePool() {
  await pool.end();
}

module.exports = { pool, checkDatabase, closePool };

"use strict";

const { adminPool } = require("../tests/helpers/db");
const { removeLeakTenant } = require("../tests/helpers/seed-tenant");

async function purgeArchivedTenants(pool, retentionDays = 30) {
  const { rows } = await pool.query(
    `SELECT id FROM restaurants
      WHERE archived_at IS NOT NULL
        AND archived_at < now() - ($1::text || ' days')::interval`,
    [retentionDays]
  );
  for (const row of rows) {
    await removeLeakTenant(pool, row.id);
  }
  return { purged: rows.length, ids: rows.map((r) => r.id) };
}

if (require.main === module) {
  (async () => {
    const retention = Number(process.env.RETENTION_DAYS || 30);
    const result = await purgeArchivedTenants(adminPool, retention);
    console.log(JSON.stringify(result));
    await adminPool.end();
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { purgeArchivedTenants };
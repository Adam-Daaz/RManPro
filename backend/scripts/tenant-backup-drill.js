"use strict";

const { adminPool } = require("../tests/helpers/db");
const { removeLeakTenant } = require("../tests/helpers/seed-tenant");

async function tenantTables(pool) {
  const { rows } = await pool.query(
    `SELECT c.table_name
       FROM information_schema.columns c
       JOIN information_schema.tables t
         ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = 'public'
        AND c.column_name = 'restaurant_id'
        AND t.table_type = 'BASE TABLE'
      ORDER BY c.table_name`
  );
  return rows.map((r) => r.table_name).filter((t) => t !== "schema_migrations");
}

async function insertableColumns(pool, table) {
  const { rows } = await pool.query(
    `SELECT column_name
       FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = $1
        AND is_generated = 'NEVER'
      ORDER BY ordinal_position`,
    [table]
  );
  return rows.map((r) => r.column_name);
}

async function backupTenant(pool, tenantId) {
  const tables = await tenantTables(pool);
  const backup = {};
  for (const table of tables) {
    const cols = await insertableColumns(pool, table);
    const { rows } = await pool.query(
      `SELECT ${cols.map((c) => `"${c}"`).join(", ")} FROM "${table}" WHERE restaurant_id = $1`,
      [tenantId]
    );
    backup[table] = rows;
  }
  return backup;
}

async function restoreTenant(pool, backup) {
  const client = await pool.connect();
  try {
    await client.query("SET session_replication_role = replica");
    for (const [table, rows] of Object.entries(backup)) {
      if (!rows || rows.length === 0) continue;
      const cols = Object.keys(rows[0]);
      const sql = `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")})`;
      for (const row of rows) {
        await client.query(
          sql,
          cols.map((c) => {
            const v = row[c];
            if (v !== null && typeof v === "object" && !(v instanceof Date) && !Buffer.isBuffer(v)) {
              return JSON.stringify(v);
            }
            return v;
          })
        );
      }
    }
    await client.query("RESET session_replication_role");
  } finally {
    client.release();
  }
}

async function runBackupDrill(pool, tenantId) {
  const backup = await backupTenant(pool, tenantId);
  const beforeCounts = Object.fromEntries(Object.entries(backup).map(([t, r]) => [t, r.length]));
  await removeLeakTenant(pool, tenantId);
  await restoreTenant(pool, backup);

  const tables = await tenantTables(pool);
  for (const table of tables) {
    const cols = await insertableColumns(pool, table);
    const { rows } = await pool.query(`SELECT count(*)::int AS c FROM "${table}" WHERE restaurant_id = $1`, [tenantId]);
    if (rows[0].c !== beforeCounts[table]) {
      throw new Error(`restore count mismatch for ${table}: ${rows[0].c} !== ${beforeCounts[table]}`);
    }
    const { rows: restoredRows } = await pool.query(
      `SELECT ${cols.map((c) => `"${c}"`).join(", ")} FROM "${table}" WHERE restaurant_id = $1`,
      [tenantId]
    );
    const sortFn = (a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b));
    const before = JSON.stringify(backup[table].slice().sort(sortFn));
    const after = JSON.stringify(restoredRows.slice().sort(sortFn));
    if (before !== after) {
      throw new Error(`restore row mismatch for ${table}`);
    }
  }
  return { tables: tables.length, rows: Object.values(beforeCounts).reduce((a, b) => a + b, 0) };
}

if (require.main === module) {
  (async () => {
    const tenantId = process.env.TENANT_ID;
    if (!tenantId) {
      console.error("TENANT_ID is required");
      process.exit(1);
    }
    const result = await runBackupDrill(adminPool, tenantId);
    console.log(JSON.stringify(result));
    await adminPool.end();
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { tenantTables, backupTenant, restoreTenant, runBackupDrill };

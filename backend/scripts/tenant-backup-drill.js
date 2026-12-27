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

async function restoreRowsOnClient(client, backup) {
  await client.query("SET session_replication_role = replica");
  try {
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
  } finally {
    await client.query("RESET session_replication_role").catch(() => {});
  }
}

async function restoreTenant(pool, backup) {
  const client = await pool.connect();
  try {
    await restoreRowsOnClient(client, backup);
  } finally {
    client.release();
  }
}

function isolationSummary(backup, tenantId, { otherTenantIds = [], markers = [] } = {}) {
  const needles = [...new Set([...otherTenantIds, ...markers].filter(Boolean).map(String))];
  const hits = [];
  for (const [table, rows] of Object.entries(backup || {})) {
    for (const row of rows || []) {
      if (row && row.restaurant_id && row.restaurant_id !== tenantId) {
        hits.push({ table, reason: "foreign_restaurant_id" });
      }
      const text = JSON.stringify(row);
      for (const needle of needles) {
        if (text.includes(needle)) hits.push({ table, reason: "foreign_marker" });
      }
    }
  }
  return {
    tenant_id: tenantId,
    checked_against: needles,
    foreign_hits: hits.length,
    clean: hits.length === 0,
  };
}

function assertBackupClean(backup, tenantId, opts) {
  const summary = isolationSummary(backup, tenantId, opts);
  if (!summary.clean) {
    throw new Error(`backup isolation failed: ${summary.foreign_hits} foreign row/marker hit(s)`);
  }
  return summary;
}

/** Restore the tenant backup into a separate scratch database and verify it. */
async function scratchRestoreDrill(scratchUrl, sourcePool, backup, tenantId, { otherTenantIds = [], markers = [] } = {}) {
  const { Client } = require("pg");
  const client = new Client({ connectionString: scratchUrl, application_name: "rman-tenant-drill-scratch" });
  await client.connect();
  try {
    const restaurantRows = await sourcePool.query("SELECT * FROM restaurants WHERE id = $1", [tenantId]);
    const scratchBackup = { ...backup, restaurants: restaurantRows.rows };
    await restoreRowsOnClient(client, scratchBackup);

    const tables = Object.keys(backup);
    let rows = 0;
    for (const table of tables) {
      const result = await client.query(
        `SELECT count(*)::int AS c FROM "${table}" WHERE restaurant_id = $1`,
        [tenantId]
      );
      const expected = (backup[table] || []).length;
      if (result.rows[0].c !== expected) {
        throw new Error(`scratch count mismatch for ${table}: ${result.rows[0].c} !== ${expected}`);
      }
      rows += expected;
    }
    const restaurant = await client.query("SELECT count(*)::int AS c FROM restaurants WHERE id = $1", [tenantId]);
    if (restaurant.rows[0].c !== 1) throw new Error("scratch restaurant row missing after restore");

    let foreign = 0;
    const otherRestaurants = await client.query(
      "SELECT count(*)::int AS c FROM restaurants WHERE id <> $1",
      [tenantId]
    );
    foreign += otherRestaurants.rows[0].c;
    for (const other of otherTenantIds) {
      const r = await client.query("SELECT count(*)::int AS c FROM restaurants WHERE id = $1", [other]);
      foreign += r.rows[0].c;
      for (const table of tables) {
        const c = await client.query(
          `SELECT count(*)::int AS c FROM "${table}" WHERE restaurant_id = $1`,
          [other]
        );
        foreign += c.rows[0].c;
      }
    }
    if (foreign > 0) throw new Error(`scratch restore found ${foreign} row(s) from another tenant`);
    if (markers.length > 0) {
      const restoredRows = { restaurants: restaurantRows.rows };
      for (const table of tables) {
        const q = await client.query(`SELECT * FROM "${table}" WHERE restaurant_id = $1`, [tenantId]);
        restoredRows[table] = q.rows;
      }
      const leak = isolationSummary(restoredRows, tenantId, { otherTenantIds, markers });
      if (!leak.clean) throw new Error("scratch restore contains another tenant's marker");
    }
    return { tables: tables.length, rows, other_tenants_found: foreign, clean: true };
  } finally {
    await client.end().catch(() => {});
  }
}

async function runBackupDrill(pool, tenantId, opts = {}) {
  const otherTenantIds = opts.otherTenantIds || [];
  const markers = opts.markers || [];
  const backup = await backupTenant(pool, tenantId);
  const isolation = assertBackupClean(backup, tenantId, { otherTenantIds, markers });
  let scratch = null;
  if (opts.scratchUrl) {
    scratch = await scratchRestoreDrill(opts.scratchUrl, pool, backup, tenantId, {
      otherTenantIds,
      markers,
    });
  }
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
  return {
    tables: tables.length,
    rows: Object.values(beforeCounts).reduce((a, b) => a + b, 0),
    isolation,
    scratch,
  };
}

if (require.main === module) {
  (async () => {
    const tenantId = process.env.TENANT_ID;
    if (!tenantId) {
      console.error("TENANT_ID is required");
      process.exit(1);
    }
    const splitEnv = (v) => String(v || "").split(",").map((s) => s.trim()).filter(Boolean);
    const result = await runBackupDrill(adminPool, tenantId, {
      otherTenantIds: splitEnv(process.env.OTHER_TENANT_IDS || process.env.OTHER_TENANT_ID),
      markers: splitEnv(process.env.OTHER_TENANT_MARKERS),
      scratchUrl: process.env.SCRATCH_DATABASE_URL || null,
    });
    console.log(JSON.stringify(result));
    await adminPool.end();
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = {
  tenantTables,
  backupTenant,
  restoreTenant,
  restoreRowsOnClient,
  runBackupDrill,
  isolationSummary,
  assertBackupClean,
  scratchRestoreDrill,
};

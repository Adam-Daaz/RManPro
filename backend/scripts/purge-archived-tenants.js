"use strict";

// Permanent purge of archived tenants, under the retention policy in
// docs/tenant-lifecycle.md.
//
// Default run is a dry run: it lists candidates and changes nothing.
// Permanent purge is disabled until a deletion policy is approved.
// --execute is refused with an error until PURGE_ENABLED is set to true.
//
// Run:
//   node scripts/purge-archived-tenants.js
//   node scripts/purge-archived-tenants.js --days 90

const fs = require("fs");
const path = require("path");
const { Client } = require("pg");
const { backupTenant } = require("./tenant-backup-drill");

const DEFAULT_RETENTION_DAYS = 90;
// Disabled after the security review until a deletion policy is approved.
const PURGE_ENABLED = false;
const PURGE_DISABLED_MESSAGE = "permanent tenant purge is disabled until a deletion policy is approved";

function retentionDays() {
  const raw = process.env.TENANT_RETENTION_DAYS;
  if (raw === undefined || raw === "") return DEFAULT_RETENTION_DAYS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error("TENANT_RETENTION_DAYS must be a positive integer");
  }
  return n;
}

function cutoffDate(days, now = new Date()) {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

async function listCandidates(db, days = retentionDays(), now = new Date()) {
  const { rows } = await db.query(
    `SELECT id, name, archived_at
       FROM restaurants
      WHERE archived_at IS NOT NULL
        AND archived_at <= $1
      ORDER BY archived_at, id`,
    [cutoffDate(days, now)]
  );
  return rows;
}

function writeBackup(backupDir, backup) {
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(backupDir, `tenant-purge-${backup.restaurant_id}-${stamp}.json`);
  fs.writeFileSync(file, JSON.stringify(backup, null, 2));
  return file;
}

async function purgeTenant(db, candidate, { approvedBy, backupDir }) {
  const restaurantId = candidate.id;
  const backup = {
    restaurant_id: restaurantId,
    created_at: new Date().toISOString(),
    tables: await backupTenant(db, restaurantId),
  };
  const restaurantRows = await db.query("SELECT * FROM restaurants WHERE id = $1", [restaurantId]);
  backup.tables.restaurants = restaurantRows.rows;
  const backupFile = writeBackup(backupDir, backup);

  const tables = Object.keys(backup.tables).filter((t) => t !== "restaurants");
  // The CLI passes a connected pg Client; tests pass a Pool.
  const isClient = db instanceof Client;
  const client = isClient ? db : await db.connect();
  try {
    await client.query("BEGIN");
    // Every row of the tenant is deleted together: skip append-only triggers
    // and foreign-key checks inside this transaction only.
    await client.query("SET LOCAL session_replication_role = replica");
    const deletedCounts = {};
    for (const table of tables) {
      const result = await client.query(`DELETE FROM "${table}" WHERE restaurant_id = $1`, [restaurantId]);
      if (result.rowCount > 0) deletedCounts[table] = result.rowCount;
    }
    const removed = await client.query("DELETE FROM restaurants WHERE id = $1", [restaurantId]);
    if (removed.rowCount !== 1) {
      throw new Error(`tenant ${restaurantId} disappeared before purge`);
    }
    deletedCounts.restaurants = 1;
    await client.query(
      `INSERT INTO tenant_purge_log
         (purged_restaurant_id, restaurant_name, approved_by, backup_file, deleted_counts)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [restaurantId, candidate.name, approvedBy, backupFile, JSON.stringify(deletedCounts)]
    );
    await client.query("COMMIT");
    return { restaurant_id: restaurantId, backup_file: backupFile, deleted_counts: deletedCounts };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    if (!isClient) client.release();
  }
}

async function purgeArchivedTenants(
  db,
  {
    days = retentionDays(),
    approvedBy = process.env.TENANT_PURGE_APPROVED_BY || "",
    execute = false,
    now = new Date(),
    backupDir = process.env.TENANT_BACKUP_DIR || path.join(__dirname, "..", "..", "backups"),
  } = {}
) {
  const candidates = await listCandidates(db, days, now);
  if (!execute) {
    return { dry_run: true, retention_days: days, candidates };
  }
  if (!PURGE_ENABLED) {
    throw new Error(PURGE_DISABLED_MESSAGE);
  }
  const approver = String(approvedBy || "").trim();
  if (!approver) {
    throw new Error("approvedBy is required to purge archived tenants");
  }
  const purged = [];
  for (const candidate of candidates) {
    purged.push(await purgeTenant(db, candidate, { approvedBy: approver, backupDir }));
  }
  return { dry_run: false, retention_days: days, purged };
}

async function main() {
  const args = process.argv.slice(2);
  const execute = args.includes("--execute");
  const flag = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const days = flag("--days") ? Number(flag("--days")) : retentionDays();
  if (!Number.isInteger(days) || days < 1) {
    console.error("purge: --days must be a positive integer");
    process.exit(1);
  }
  const approvedBy = flag("--approved-by") || process.env.TENANT_PURGE_APPROVED_BY || "";
  if (execute && !PURGE_ENABLED) {
    console.error(`purge: ${PURGE_DISABLED_MESSAGE}`);
    process.exit(1);
  }
  const url =
    process.env.DATABASE_URL_MIGRATE ||
    process.env.DATABASE_URL ||
    "postgres://restaurant_user:local_dev_password@localhost:5432/restaurant";
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const result = await purgeArchivedTenants(client, { days, approvedBy, execute });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`purge: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { purgeArchivedTenants, listCandidates, retentionDays, PURGE_ENABLED, PURGE_DISABLED_MESSAGE };

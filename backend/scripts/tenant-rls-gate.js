"use strict";

// Tenant RLS gate.
//
// Every public base table with a restaurant_id column must have row-level
// security enabled, forced, and a policy that compares restaurant_id. This
// runs in CI after the migrations so a new table cannot ship without tenant
// isolation.
//
// Run: npm run audit:rls -- --pass   (DATABASE_URL_MIGRATE or DATABASE_URL)
//
// A table may be exempted only with a reason in tenant-rls-allowlist.json:
//   { "tables": { "table_name": "why it is safe" } }

const fs = require("fs");
const path = require("path");
const { Client } = require("pg");

const ALLOWLIST = path.join(__dirname, "tenant-rls-allowlist.json");

function readAllowlist() {
  try {
    const parsed = JSON.parse(fs.readFileSync(ALLOWLIST, "utf8"));
    return parsed && parsed.tables && typeof parsed.tables === "object" ? parsed.tables : {};
  } catch (err) {
    if (err.code === "ENOENT") return {};
    throw err;
  }
}

/**
 * Check the live database. Returns { tables, ok, allowlisted, missing }.
 * `missing` lists tables whose RLS is off, not forced, or has no tenant policy.
 */
async function checkRls(db) {
  const allowlist = readAllowlist();
  const { rows } = await db.query(
    `SELECT c.relname,
            c.relrowsecurity,
            c.relforcerowsecurity,
            EXISTS (
              SELECT 1 FROM pg_policies p
               WHERE p.schemaname = 'public'
                 AND p.tablename = c.relname
                 AND (p.qual ILIKE '%restaurant_id%' OR p.with_check ILIKE '%restaurant_id%')
            ) AS has_policy
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN information_schema.columns col
         ON col.table_schema = 'public'
        AND col.table_name = c.relname
        AND col.column_name = 'restaurant_id'
      WHERE n.nspname = 'public'
        AND c.relkind = 'r'
        AND c.relname <> 'schema_migrations'
      ORDER BY c.relname`
  );

  const ok = [];
  const allowlisted = [];
  const missing = [];
  for (const row of rows) {
    const problems = [];
    if (!row.relrowsecurity) problems.push("rls disabled");
    if (!row.relforcerowsecurity) problems.push("rls not forced");
    if (!row.has_policy) problems.push("no tenant policy");
    if (problems.length === 0) {
      ok.push(row.relname);
    } else if (Object.prototype.hasOwnProperty.call(allowlist, row.relname)) {
      allowlisted.push({ table: row.relname, reason: allowlist[row.relname] });
    } else {
      missing.push({ table: row.relname, problems });
    }
  }
  return { tables: rows.length, ok, allowlisted, missing };
}

async function main() {
  const url =
    process.env.DATABASE_URL_MIGRATE ||
    process.env.DATABASE_URL ||
    "postgres://restaurant_user:local_dev_password@localhost:5432/restaurant";
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const result = await checkRls(client);
    console.log(
      `rls gate: ${result.tables} tables, ${result.ok.length} ok, ` +
        `${result.allowlisted.length} allowlisted, ${result.missing.length} missing`
    );
    for (const item of result.missing) {
      console.error(`  ${item.table}: ${item.problems.join(", ")}`);
    }
    if (result.missing.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { checkRls, readAllowlist };

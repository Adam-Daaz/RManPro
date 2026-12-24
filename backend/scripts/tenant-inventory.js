"use strict";

// Tenant inventory.
//
// Writes docs/tenant-inventory.md from the live database, so the list can
// never drift from the schema:
//   * every table and view in the public schema;
//   * its class: tenant root, tenant-scoped, child-of (with the parent and the
//     join key), or global reference;
//   * the code that touches it (backend/src, backend/scripts, print-agent).
//
// It also compares the live tables with the tables the migration files create,
// so a migration that was never applied shows up as a missing table.
//
// Run: npm run audit:inventory   (DATABASE_URL must point at a migrated database)

const fs = require("fs");
const path = require("path");
const { Client } = require("pg");

const ROOT = path.join(__dirname, "..", "..");
const OUT = path.join(ROOT, "docs", "tenant-inventory.md");
const CODE_DIRS = ["backend/src", "backend/scripts", "print-agent"];

// Which foreign key owns each child table. Several child tables point at two
// parents (a transfer line points at a transfer and at an item), so the owner
// is named here instead of guessed.
const CHILD_OWNER = {
  checklist_items: { parent: "checklists", column: "checklist_id" },
  checklist_run_items: { parent: "checklist_runs", column: "run_id" },
  inventory_count_items: { parent: "inventory_counts", column: "count_id" },
  inventory_transfer_items: { parent: "inventory_transfers", column: "transfer_id" },
  mfa_recovery_codes: { parent: "staff", column: "staff_id" },
  purchase_order_items: { parent: "purchase_orders", column: "purchase_order_id" },
};

// Not created by a migration file: database/migrate.sh creates it before it
// applies anything, and it holds the applied-file list, not tenant data.
const GLOBAL_REFERENCES = [
  {
    name: "schema_migrations",
    note: "created by database/migrate.sh:153; tracks applied files, no tenant data",
  },
];

function walk(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(js|sql)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function migrationTables() {
  const names = new Set();
  for (const file of fs.readdirSync(path.join(ROOT, "database"))) {
    if (!file.endsWith(".sql")) continue;
    const sql = fs.readFileSync(path.join(ROOT, "database", file), "utf8");
    const re = /CREATE TABLE (?:IF NOT EXISTS )?["']?([a-z_]+)["']?/gi;
    let m;
    while ((m = re.exec(sql))) names.add(m[1]);
  }
  return names;
}

// Find the FK path from an unscoped table to a table that has restaurant_id.
function findParent(table, scoped, fks, seen = new Set()) {
  if (seen.has(table)) return null;
  seen.add(table);
  for (const fk of fks.filter((f) => f.table_name === table)) {
    if (scoped.has(fk.parent)) {
      return { parent: fk.parent, column: fk.column_name, via: "direct" };
    }
  }
  for (const fk of fks.filter((f) => f.table_name === table)) {
    const up = findParent(fk.parent, scoped, fks, seen);
    if (up) {
      return {
        parent: up.parent,
        column: fk.column_name,
        via: `through ${fk.parent}.${up.column}`,
      };
    }
  }
  return null;
}

async function main() {
  const client = new Client({
    connectionString: process.env.DATABASE_URL_MIGRATE || process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    const objects = await client.query(
      `SELECT table_name, table_type
         FROM information_schema.tables
        WHERE table_schema = 'public'
        ORDER BY table_name`
    );
    const scopedRows = await client.query(
      `SELECT table_name
         FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name = 'restaurant_id'`
    );
    const fks = await client.query(
      `SELECT tc.table_name, kcu.column_name, ccu.table_name AS parent
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON kcu.constraint_name = tc.constraint_name
          AND kcu.table_schema = tc.table_schema
         JOIN information_schema.constraint_column_usage ccu
           ON ccu.constraint_name = tc.constraint_name
          AND ccu.table_schema = tc.table_schema
        WHERE tc.constraint_type = 'FOREIGN KEY'
          AND tc.table_schema = 'public'`
    );

    const scoped = new Set(scopedRows.rows.map((r) => r.table_name));
    const files = CODE_DIRS.flatMap((dir) => walk(path.join(ROOT, dir)));
    const self = path.join(__dirname, "tenant-inventory.js");

    const rows = objects.rows.map((obj) => {
      const name = obj.table_name;
      const type = obj.table_type === "VIEW" ? "view" : "table";
      let cls;
      let parent = "";
      if (name === "restaurants") {
        cls = "tenant root";
      } else if (scoped.has(name)) {
        cls = "tenant-scoped";
      } else {
        const found = CHILD_OWNER[name] || findParent(name, scoped, fks.rows);
        if (found) {
          cls = "child-of";
          parent = `\`${found.parent}\` via \`${found.column}\``;
          if (found.via && found.via !== "direct") parent += ` (${found.via})`;
        } else {
          cls = "global reference";
          parent = "no path to a tenant table";
        }
      }
      const re = new RegExp(`\\b${name}\\b`);
      const hits = files
        .filter((f) => f !== self)
        .map((f) => {
          const text = fs.readFileSync(f, "utf8");
          const count = (text.match(new RegExp(re.source, "g")) || []).length;
          return { file: path.relative(ROOT, f), count };
        })
        .filter((h) => h.count > 0)
        .sort((a, b) => b.count - a.count);
      return { name, type, cls, parent, hits };
    });

    for (const ref of GLOBAL_REFERENCES) {
      if (rows.some((r) => r.name === ref.name)) continue;
      rows.push({ name: ref.name, type: "table", cls: "global reference", parent: ref.note, hits: [] });
    }
    rows.sort((a, b) => {
      if (a.name === "restaurants") return -1;
      if (b.name === "restaurants") return 1;
      return a.name.localeCompare(b.name);
    });

    const expected = migrationTables();
    const liveTables = new Set(rows.filter((r) => r.type === "table").map((r) => r.name));
    const missing = [...expected].filter((t) => !liveTables.has(t)).sort();
    const counts = {
      table: objects.rows.filter((o) => o.table_type === "BASE TABLE").length,
      view: rows.filter((r) => r.type === "view").length,
      scoped: rows.filter((r) => r.cls === "tenant-scoped").length,
      child: rows.filter((r) => r.cls === "child-of").length,
      global: rows.filter((r) => r.cls === "global reference").length,
    };

    const lines = [];
    lines.push("# Tenant inventory (generated)");
    lines.push("");
    lines.push("Do not edit by hand. Run `npm run audit:inventory` in `backend/` to");
    lines.push("rebuild it from the live schema. Phase 2 of `plan-tenant-isolation.md`.");
    lines.push("");
    lines.push(`Live schema: **${counts.table} tables and ${counts.view} views** in \`information_schema\`.`);
    lines.push(
      `Classes: **${counts.scoped} tenant-scoped** (own \`restaurant_id\`), ` +
        `**${counts.child} child-of**, **${counts.global} global reference**, ` +
        "**1 tenant root** (`restaurants`)."
    );
    lines.push("");
    lines.push(
      `Migration files create ${expected.size} tables. ` +
        (missing.length
          ? `**Missing from the live database:** ${missing.map((t) => `\`${t}\``).join(", ")}.`
          : "Every one of them exists in the live database.")
    );
    lines.push("");
    lines.push("## Classes");
    lines.push("");
    lines.push("| Class | Meaning | RLS plan |");
    lines.push("|---|---|---|");
    lines.push(
      "| tenant root | `restaurants`; the row is the tenant | policy `id = current tenant` |"
    );
    lines.push(
      "| tenant-scoped | has `restaurant_id` | policy `restaurant_id = current tenant` (Stage E) |"
    );
    lines.push(
      "| child-of | no `restaurant_id`; reaches a tenant through its parent | Phase 14 adds the column and backfills it from the parent |"
    );
    lines.push(
      "| global reference | no tenant data | no policy; note it in the exceptions list |"
    );
    lines.push("");
    lines.push("## Objects");
    lines.push("");
    lines.push("| # | Object | Type | Class | Parent / join key | Code touches |");
    lines.push("|---|---|---|---|---|---|");
    rows.forEach((row, i) => {
      const shown = row.hits.slice(0, 8).map((h) => `\`${h.file}\` (${h.count})`);
      const more = row.hits.length > 8 ? ` +${row.hits.length - 8} more` : "";
      const code = row.hits.length ? shown.join("<br>") + more : "—";
      lines.push(
        `| ${i + 1} | \`${row.name}\` | ${row.type} | ${row.cls} | ${row.parent || "—"} | ${code} |`
      );
    });
    lines.push("");
    lines.push("## Child tables (Phase 14 input)");
    lines.push("");
    lines.push("| Child | Parent | Join column | Columns to backfill |");
    lines.push("|---|---|---|---|");
    for (const row of rows.filter((r) => r.cls === "child-of")) {
      const fk = fks.rows.find(
        (f) => f.table_name === row.name && row.parent.includes(`\`${f.parent}\``)
      );
      const parentId = fk ? `${fk.parent}.id` : "?";
      lines.push(
        `| \`${row.name}\` | ${row.parent} | \`${fk ? fk.column_name : "?"}\` | \`restaurant_id\` from \`${parentId}\` |`
      );
    }
    lines.push("");
    lines.push("## Checks");
    lines.push("");
    lines.push("- Every object has a class; no row says unknown.");
    lines.push(
      `- Object count equals \`information_schema.tables\` for the public schema: ` +
        `${counts.table + counts.view} objects (${counts.table} tables + ${counts.view} views), ` +
        "plus `schema_migrations`, which `migrate.sh` creates and this build does not have."
    );
    lines.push(
      "- A future migration adds a table here only after it runs; the generator reports any migration table that is missing from the live database."
    );
    lines.push("");

    fs.writeFileSync(OUT, lines.join("\n"));
    console.log(`wrote ${path.relative(ROOT, OUT)}: ${rows.length} objects`);
    if (missing.length) {
      console.error(`missing tables: ${missing.join(", ")}`);
      process.exitCode = 1;
    }
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});

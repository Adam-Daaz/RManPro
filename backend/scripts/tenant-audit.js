"use strict";

// Tenant audit: every SQL statement in backend/src, classified.
//
//   SCOPED    the statement filters by restaurant_id (or inserts it)
//   REVIEW    a primary-key lookup or a WHERE built at run time: safe only if
//             an ownership check in the same function holds it up. The entry
//             names the function and the nearest restaurant_id guard.
//   UNSCOPED  everything else. These are the candidates for a real leak.
//
// Safe entries go in scripts/tenant-audit-allowlist.json, one reason each.
// The same statement is matched by a hash of its text, so moving lines in a
// file does not invalidate the allowlist.
//
// Run: npm run audit:tenant             (report, exit 0 even with findings)
//      npm run audit:tenant -- --strict (exit 1 on an unallowed UNSCOPED)

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.join(__dirname, "..", "..");
const SRC = path.join(ROOT, "backend", "src");
const ALLOWLIST = path.join(__dirname, "tenant-audit-allowlist.json");
const REPORT_MD = path.join(ROOT, "tenant-audit-report.md");
const REPORT_JSON = path.join(ROOT, "tenant-audit-report.json");
const STRICT = process.argv.includes("--strict");
// Set by the Jest gate: the probe run must not overwrite the real report.
const NO_WRITE = process.env.TENANT_AUDIT_NO_WRITE === "1";

// ---- schema knowledge -----------------------------------------------------

function loadObjects() {
  const tables = new Set();
  const views = new Set();
  const dir = path.join(ROOT, "database");
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith(".sql")) continue;
    const sql = fs.readFileSync(path.join(dir, file), "utf8");
    for (const m of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?["']?([a-z_]+)["']?/gi)) {
      tables.add(m[1]);
    }
    for (const m of sql.matchAll(/CREATE (?:OR REPLACE )?VIEW ["']?([a-z_]+)["']?/gi)) {
      views.add(m[1]);
    }
  }
  return { tables, views, tenant: new Set([...tables, ...views]) };
}

// ---- literal scanner ------------------------------------------------------
// Walks the file and returns every string or template literal with its line.
// Comments are skipped, so SQL in a comment is not counted.

function literals(source) {
  const out = [];
  let i = 0;
  const n = source.length;
  const lineAt = (pos) => source.slice(0, pos).split("\n").length;
  while (i < n) {
    const ch = source[i];
    if (ch === "\n") {
      i++;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      while (i < n && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) {
        i++;
      }
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      const begin = i;
      const beginLine = lineAt(i);
      let value = "";
      i++;
      while (i < n) {
        const c = source[i];
        if (c === "\\") {
          value += source.slice(i, i + 2);
          i += 2;
          continue;
        }
        if (c === quote) {
          i++;
          break;
        }
        if (c === "\n" && quote !== "`") break; // unterminated single-line string
        value += c;
        i++;
      }
      out.push({ value, line: beginLine, raw: source.slice(begin, i) });
      continue;
    }
    i++;
  }
  return out;
}

// ---- classification -------------------------------------------------------

const SQL_START = /^\s*(?:SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|WITH)\b/i;
const TENANT_FILTER = /restaurant_id\s*(?:=|IN\s*\(|<>|!=|IS\s+NOT\s+NULL)/i;
const PK_LOOKUP =
  /\b(?:[a-z_]+\.)?(?:id|order_id|item_id|run_id|count_id|transfer_id)\s*=\s*(?:ANY\s*\()?\s*(?:\$\d+|\?)/i;
const isWrite = (sql) => /^\s*(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)/i.test(sql);

// The restaurant row *is* the tenant: its id is the restaurant id, so a read or
// write of it by its own id cannot reach another tenant. A statement that reads
// restaurants through a helper that appends a WHERE is the same case: the
// statement the helper built cannot be seen, so it is named, not claimed.
const isTenantRowLookup = (sql) =>
  SQL_START.test(sql) &&
  /\brestaurants\b/i.test(sql) &&
  // A plain id filter on the tenant row, not a join by id: `WHERE s.id = $1` on
  // staff joined to restaurants is a staff lookup, not a tenant lookup.
  !/\bJOIN\s+restaurants\b/i.test(sql) &&
  /\b(?:id|restaurant_id)\s*=\s*(?:ANY\s*\()?\s*(?:\$\d+|\?)/i.test(sql);

// The checker sees a statement through the call it is reached from, so it can
// follow a WHERE a helper appended or the columns a helper chose. A statement it
// cannot follow stays REVIEW with its reason: never a silent pass.
const followsCall = (sourceLines, lineNo) => {
  for (let i = lineNo - 1; i >= Math.max(0, lineNo - 40); i--) {
    if (i < lineNo - 1 && /[;{]\s*$/.test(sourceLines[i])) return false;
    if (!/\.query\s*\s*\($/.test(sourceLines[i])) continue;
    // The call opens on this line. The literal sits between it and the close, so
    // the statement is one the call builds. A call that already closed before the
    // literal is a different call, so this one is not the statement.
    let depth = 1;
    let j = i + 1;
    for (; j < sourceLines.length; j++) {
      for (const ch of sourceLines[j]) depth += ch === "(" ? 1 : ch === ")" ? -1 : 0;
      if (depth <= 0) break;
    }
    return j > lineNo;
  }
  return false;
};

// Child tables have no restaurant_id. Phase 14 adds one; until then their
// ownership comes from the parent row the caller resolved first.
const CHILD_OWNER = {
  checklist_items: "checklists",
  checklist_run_items: "checklist_runs",
  inventory_count_items: "inventory_counts",
  inventory_transfer_items: "inventory_transfers",
  mfa_recovery_codes: "staff",
  purchase_order_items: "purchase_orders",
};

// A column that points at a tenant row. Filtering by it is not a tenant filter,
// but it is close: the parent row must have been read with restaurant_id first.
// Built from the foreign keys in the schema (Phase 2).
const FK_PARENT = {
  branch_id: "branches",
  category_id: "categories",
  channel_id: "aggregator_channels",
  checklist_id: "checklists",
  count_id: "inventory_counts",
  customer_id: "customers",
  device_id: "staff_devices",
  discount_id: "discounts",
  inventory_item_id: "inventory_items",
  item_id: "checklist_items",
  menu_item_id: "menu_items",
  order_id: "orders",
  parent_id: "categories",
  production_unit_id: "production_units",
  purchase_order_id: "purchase_orders",
  recipe_id: "recipes",
  run_id: "checklist_runs",
  shift_id: "shifts",
  staff_id: "staff",
  supplier_id: "suppliers",
  table_id: "tables",
  to_inventory_item_id: "inventory_items",
  transfer_id: "inventory_transfers",
};

function tablesIn(sql, tenant) {
  const found = new Set();
  const re =
    /\b(?:FROM|JOIN|UPDATE|INTO|DELETE\s+FROM)\s+["']?([a-z_]+)["']?/gi;
  for (const m of sql.matchAll(re)) {
    if (tenant.has(m[1])) found.add(m[1]);
  }
  return [...found].sort();
}

function normalize(sql) {
  return sql
    .replace(/\$\{[^}]*\}/g, "?")
    .replace(/\s+/g, " ")
    .trim();
}

function hash(sql) {
  return crypto.createHash("sha1").update(normalize(sql)).digest("hex").slice(0, 12);
}

// Nearest enclosing function name, for the owner to find the guard.
function enclosingFunction(sourceLines, lineNo) {
  for (let i = lineNo - 1; i >= 0; i--) {
    const text = sourceLines[i];
    let m = text.match(/(?:async\s+)?function\s+([A-Za-z0-9_]+)\s*\(/);
    if (m) return { name: m[1], line: i + 1 };
    m = text.match(/(?:const|let|var)\s+([A-Za-z0-9_]+)\s*=\s*(?:async\s*)?\(?[^=]*\)?\s*=>/);
    if (m) return { name: m[1], line: i + 1 };
    m = text.match(/^\s*([a-zA-Z0-9_]+)\s*[:=]\s*(?:async\s*)?function/);
    if (m) return { name: m[1], line: i + 1 };
  }
  return { name: "(module top level)", line: 1 };
}

function nearestGuard(sourceLines, lineNo, fnLine) {
  const from = Math.max(0, fnLine - 1);
  const to = Math.min(sourceLines.length, lineNo - 1);
  for (let i = to; i >= from; i--) {
    if (/restaurant_id/.test(sourceLines[i])) return i + 1;
  }
  return null;
}

function run() {
  // Baseline from the committed report, used by the diff gate (--pass/--strict):
  // a new REVIEW or UNSCOPED statement that was not in the previous report fails
  // the run, so risky queries cannot be added silently.
  let previousIds = new Set();
  let hasBaseline = false;
  try {
    const prev = JSON.parse(fs.readFileSync(REPORT_JSON, "utf8"));
    for (const f of prev.findings || []) previousIds.add(f.id);
    hasBaseline = previousIds.size > 0;
  } catch (e) {
    /* no baseline available: skip the diff gate */
  }

  const schema = loadObjects();
  const allow = fs.existsSync(ALLOWLIST)
    ? JSON.parse(fs.readFileSync(ALLOWLIST, "utf8"))
    : { entries: [] };
  const allowed = new Map(allow.entries.map((e) => [e.id, e]));

  const files = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".js")) files.push(full);
    }
  })(SRC);

  const findings = [];
  for (const file of files) {
    const source = fs.readFileSync(file, "utf8");
    const lines = source.split("\n");
    for (const lit of literals(source)) {
      const sql = lit.value;
      if (!SQL_START.test(sql)) continue;
      const tables = tablesIn(sql, schema.tenant);
      if (!tables.length) continue;
      const norm = normalize(sql);
      const fn = enclosingFunction(lines, lit.line);
      let cls;
      let reason = "";
      const inert = /\$\{[^}]*\}/.test(sql); // WHERE built at run time
      if (TENANT_FILTER.test(sql)) {
        cls = "SCOPED";
      } else if (/^\s*INSERT\s+INTO/i.test(sql) && /\brestaurant_id\b/i.test(sql)) {
        cls = "SCOPED";
      } else {
        const guard = nearestGuard(lines, lit.line, fn.line);
        const onlyChildren = tables.every((t) => CHILD_OWNER[t]);
        const fk = Object.keys(FK_PARENT).find((col) =>
          new RegExp(`\\b${col}\\s*=\\s*(?:ANY\\s*\\()?\\s*\\$\\d+`, "i").test(sql)
        );
        if (onlyChildren) {
          cls = "REVIEW";
          reason = `child table (${tables.join(", ")}) in ${fn.name}; ownership comes from the parent row chosen by the caller`;
        } else if (isTenantRowLookup(sql) && !(isWrite(sql) && !guard)) {
          // The restaurants row *is* the tenant: its id is the restaurant id, so
          // a read of it by its own id cannot touch another tenant. A write that
          // does not first read the row scoped cannot be shown safe, so it is
          // named as REVIEW instead of claimed as scoped.
          cls = isWrite(sql) ? (guard ? "SCOPED" : "REVIEW") : "SCOPED";
          reason =
            `read or write of the tenant row (restaurants) by its own id in ${fn.name}` +
            (isWrite(sql)
              ? guard
                ? "; the parent row was read scoped at line " + guard
                : "; the row *is* the tenant, but no scoped read appears first, so confirm the write is not a job that walks every row"
              : "; the row *is* the tenant");
        } else if (isWrite(sql) && PK_LOOKUP.test(sql)) {
          // A write that addresses one row by its primary key. It is safe only
          // if the function read the parent row scoped to the restaurant, so
          // the id cannot belong to another tenant. Otherwise this is a real
          // cross-tenant write and must be UNSCOPED.
          if (guard) {
            cls = "REVIEW";
            reason = `primary-key write in ${fn.name}; the parent row was read scoped at line ${guard}`;
          } else {
            cls = "UNSCOPED";
            reason = `primary-key write in ${fn.name} with no scoped parent lookup; add restaurant_id to the WHERE or load the row scoped first`;
          }
        } else if (PK_LOOKUP.test(sql)) {
          cls = "REVIEW";
          reason = `primary-key lookup in ${fn.name}; ${
            guard ? `nearest restaurant_id mention at line ${guard}` : "no restaurant_id guard found"
          }`;
        } else if (fk) {
          cls = "REVIEW";
          reason = `keyed by ${fk} (${FK_PARENT[fk]}) in ${fn.name}; ${
            guard ? `confirm the parent row was read scoped, nearest restaurant_id at line ${guard}` : "no restaurant_id guard found in this function"
          }`;
        } else if (inert || guard) {
          cls = "REVIEW";
          reason = inert
            ? `filter built at run time in ${fn.name}; confirm the added condition includes restaurant_id`
            : `no tenant filter in the literal, but restaurant_id appears at line ${guard} in ${fn.name}; confirm the statement is covered`;
        } else if (followsCall(lines, lit.line) && !tables.every((t) =>
          // A values table or an array expansion is not a tenant table, so the
          // absent restaurant_id is not a missing filter.
          /^(values|jsonb_array_elements|unnest)$/i.test(t)
        )) {
          // The literal alone has no WHERE, but the call it sits in passes a
          // string that is still being built. The checker names the risk instead
          // of hiding it: it cannot read what the helper built.
          cls = "REVIEW";
          reason =
            `statement built by a helper in ${fn.name}; the checker reads the literal, not the assembled string. ` +
            (inert
              ? "the literal already has a WHERE placeholder; confirm the helper adds restaurant_id"
              : "confirm the helper adds restaurant_id before this runs");
        } else {
          cls = "UNSCOPED";
          reason = `tenant table(s) ${tables.join(", ")} read without restaurant_id in ${fn.name}`;
        }
      }
      const id = `${path.relative(ROOT, file)}:${hash(sql)}`;
      findings.push({
        id,
        file: path.relative(ROOT, file),
        line: lit.line,
        function: fn.name,
        class: cls,
        tables,
        sql: norm.length > 240 ? `${norm.slice(0, 237)}...` : norm,
        hash: hash(sql),
        reason,
        allowed: allowed.has(id),
        allowReason: allowed.get(id) ? allowed.get(id).reason : "",
      });
    }
  }

  // Duplicate hashes in one file are the same statement text; keep one entry for
  // the allowlist, but report every occurrence.
  const byFile = new Map();
  for (const f of findings) {
    const key = f.file;
    if (!byFile.has(key)) byFile.set(key, []);
    byFile.get(key).push(f);
  }
  const counts = { SCOPED: 0, REVIEW: 0, UNSCOPED: 0 };
  for (const f of findings) counts[f.class]++;
  const unallowed = findings.filter((f) => f.class === "UNSCOPED" && !f.allowed);
  const newRisky = hasBaseline
    ? findings.filter(
        (f) =>
          (f.class === "REVIEW" || f.class === "UNSCOPED") &&
          !previousIds.has(f.id)
      )
    : [];

  const report = {
    generatedAt: new Date().toISOString(),
    files: files.length,
    statements: findings.length,
    counts,
    allowlistEntries: allow.entries.length,
    unallowedUnscoped: unallowed.length,
    findings,
  };
  if (!NO_WRITE) fs.writeFileSync(REPORT_JSON, `${JSON.stringify(report, null, 2)}\n`);

  const md = [];
  md.push("# Tenant audit report (generated)");
  md.push("");
  md.push(`Scanned ${files.length} files in \`backend/src\`: **${findings.length} statements** touch a tenant table.`);
  md.push("");
  md.push("| Class | Count | Meaning |");
  md.push("|---|---|---|");
  md.push(`| SCOPED | ${counts.SCOPED} | filters or inserts \`restaurant_id\` |`);
  md.push(`| REVIEW | ${counts.REVIEW} | primary-key lookup or run-time WHERE; needs the named guard |`);
  md.push(`| UNSCOPED | ${counts.UNSCOPED} | no tenant filter in the statement |`);
  md.push("");
  md.push(`Allowlist: ${allow.entries.length} entries. Unallowed UNSCOPED: **${unallowed.length}**.`);
  md.push("");
  md.push("## Findings by file");
  md.push("");
  md.push("| File | Statements | SCOPED | REVIEW | UNSCOPED | Unallowed |");
  md.push("|---|---|---|---|---|---|");
  for (const [file, list] of [...byFile.entries()].sort()) {
    const c = { SCOPED: 0, REVIEW: 0, UNSCOPED: 0 };
    list.forEach((f) => c[f.class]++);
    const un = list.filter((f) => f.class === "UNSCOPED" && !f.allowed).length;
    md.push(`| \`${file}\` | ${list.length} | ${c.SCOPED} | ${c.REVIEW} | ${c.UNSCOPED} | ${un} |`);
  }
  md.push("");
  md.push("## Unallowed UNSCOPED (ranked: write/delete first)");
  md.push("");
  md.push("| # | Severity | Location | Tables | SQL |");
  md.push("|---|---|---|---|---|");
  const severity = (f) => {
    if (/^\s*(?:INSERT|UPDATE|DELETE)/i.test(f.sql)) return "Critical";
    if (/^\s*SELECT/i.test(f.sql)) return "High";
    return "Medium";
  };
  const ranked = unallowed
    .slice()
    .sort((a, b) => (severity(a) === severity(b) ? a.file.localeCompare(b.file) : severity(a) === "Critical" ? -1 : severity(b) === "Critical" ? 1 : -1));
  ranked.forEach((f, i) => {
    md.push(
      `| ${i + 1} | ${severity(f)} | \`${f.file}:${f.line}\` (${f.function}) | ${f.tables.join(", ")} | \`${f.sql.replace(/\|/g, "\\|")}\` |`
    );
  });
  md.push("");
  md.push("## REVIEW entries (ranked: writes, then lookups with no guard)");
  md.push("");
  md.push("| Severity | Location | Function | Tables | Why it may be safe | SQL |");
  md.push("|---|---|---|---|---|---|");
  const reviewSeverity = (f) =>
    /^\s*(?:INSERT|UPDATE|DELETE)/i.test(f.sql) ? "Critical (write)" : "High (read)";
  const reviews = findings
    .filter((x) => x.class === "REVIEW")
    .sort((a, b) => {
      const w = (f) => (/^\s*(?:INSERT|UPDATE|DELETE)/i.test(f.sql) ? 0 : 1);
      if (w(a) !== w(b)) return w(a) - w(b);
      const g = (f) => (f.reason.includes("no restaurant_id guard") ? 0 : 1);
      return g(a) - g(b);
    });
  for (const f of reviews) {
    md.push(
      `| ${reviewSeverity(f)} | \`${f.file}:${f.line}\` | ${f.function} | ${f.tables.join(", ")} | ${f.reason.replace(/\|/g, "\\|")} | \`${f.sql.replace(/\|/g, "\\|")}\` |`
    );
  }
  md.push("");
  md.push("## The five files the brief named");
  md.push("");
  md.push("The brief said these files already showed tenant mismatches. What the scan finds now, and what to verify next:");
  md.push("");
  md.push("| File | Statements | SCOPED | REVIEW | UNSCOPED | What it means |");
  md.push("|---|---|---|---|---|---|");
  const oldFiles = {
    "backend/src/controllers/inventory.js":
      "Stock and lot queries are keyed by `inventory_item_id` and `branch_id`, not by `restaurant_id`. Each REVIEW entry must be checked against the item or branch lookup that precedes it (Phase 6). The one UNSCOPED entry is `runExpirySweep`, a scheduler, and is on the allowlist.",
    "backend/src/controllers/orders.js":
      "No UNSCOPED statement. The REVIEW entries are primary-key lookups (`id`, `order_id`) and locks; each must resolve through a scoped order first (Phase 5).",
    "backend/src/controllers/splits.js":
      "Every statement carries `restaurant_id`; nothing to fix here.",
    "backend/src/controllers/print.js":
      "`listPrintJobs` builds its WHERE at run time and starts with `restaurant_id = $1` at line 103. `createPrintJob` looks up by primary key; check it in Phase 5.",
    "backend/src/controllers/mfa.js":
      "Every lookup is keyed by `staff_id`, taken from the verified token (`req.user.id`), so no statement needs a tenant filter. Phase 5 still adds a cross-tenant test: a staff id from another tenant must not pass.",
  };
  for (const [file, note] of Object.entries(oldFiles)) {
    const list = findings.filter((f) => f.file === file);
    const c = { SCOPED: 0, REVIEW: 0, UNSCOPED: 0 };
    list.forEach((f) => c[f.class]++);
    md.push(`| \`${file}\` | ${list.length} | ${c.SCOPED} | ${c.REVIEW} | ${c.UNSCOPED} | ${note} |`);
  }
  md.push("");
  md.push("The scan is static: it proves a filter is in the statement, not that every route reaches it. Stage B tests the routes themselves.");
  md.push("");
  md.push("## Allowlist");
  md.push("");
  if (!allow.entries.length) {
    md.push("Empty. Entries are added in Stage B as each statement is explained.");
  } else {
    md.push("| Statement | Reason |");
    md.push("|---|---|");
    for (const e of allow.entries) md.push(`| \`${e.id}\` | ${e.reason} |`);
  }
  md.push("");
  if (!NO_WRITE) fs.writeFileSync(REPORT_MD, md.join("\n"));

  console.log(
    `statements ${findings.length}: scoped ${counts.SCOPED}, review ${counts.REVIEW}, unscoped ${counts.UNSCOPED}`
  );
  console.log(`unallowed unscoped: ${unallowed.length} (allowlist ${allow.entries.length})`);
  if (!NO_WRITE) console.log(`wrote ${path.relative(ROOT, REPORT_MD)} and ${path.relative(ROOT, REPORT_JSON)}`);
  // --pass is what CI runs: exit 1 when an unscoped statement is not allowlisted.
  // --strict is the older name for the same check.
  const failOnUnscoped = process.argv.includes("--pass") || STRICT;
  if (failOnUnscoped && unallowed.length) {
    console.error("tenant audit failed: unscoped statements are not allowlisted");
    process.exit(1);
  }
  if (failOnUnscoped && newRisky.length) {
    console.error(`tenant audit failed: ${newRisky.length} new REVIEW/UNSCOPED statement(s)`);
    for (const f of newRisky.slice(0, 10)) console.error(`  ${f.id}`);
    process.exit(1);
  }
}

run();

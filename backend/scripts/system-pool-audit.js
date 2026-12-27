"use strict";

/**
 * systemPool audit (tenant isolation governance, gate S1).
 *
 * Every file under backend/src that uses systemPool must be covered by one of
 * the 12 approved paths in system-pool-allowlist.json. The dedicated
 * PostgreSQL LISTEN/NOTIFY client for WebSocket fanout is listed separately as
 * infrastructure and does not count as a tenant path.
 *
 * Run: npm run audit:system-pool -- --pass
 */

const fs = require("fs");
const path = require("path");

const DEFAULT_SRC = path.join(__dirname, "..", "src");
const DEFAULT_ALLOWLIST = path.join(__dirname, "system-pool-allowlist.json");

function walk(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules") continue;
      walk(full, base, out);
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      out.push(path.relative(base, full).split(path.sep).join("/"));
    }
  }
  return out;
}

function readAllowlist(file = DEFAULT_ALLOWLIST) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/**
 * Pure check over a map of { relativePath: sourceText }. Returns violations
 * and the per-path file usage.
 */
function auditSources(sources, allowlist) {
  const paths = Array.isArray(allowlist && allowlist.paths) ? allowlist.paths : [];
  const infra = Array.isArray(allowlist && allowlist.infrastructure)
    ? allowlist.infrastructure
    : [];
  const fileToPath = new Map();
  for (const p of paths) {
    for (const f of p.files || []) fileToPath.set(f, p);
  }
  const infraFiles = new Set();
  for (const i of infra) for (const f of i.files || []) infraFiles.add(f);

  const systemPoolFiles = [];
  const infraUsages = [];
  const violations = [];

  for (const [file, source] of Object.entries(sources)) {
    const usesSystemPool = /\bsystemPool\b/.test(source) && file !== "db/system-pool.js";
    const usesListenClient = /\bnew\s+pg\.Client\s*\(/.test(source) || /\bLISTEN\s+/.test(source);
    if (usesSystemPool) {
      systemPoolFiles.push(file);
      if (!fileToPath.has(file)) {
        violations.push(`systemPool used outside the allowlist: ${file}`);
      }
    }
    if (usesListenClient) {
      infraUsages.push(file);
      if (!infraFiles.has(file)) {
        violations.push(`dedicated pg LISTEN client outside infrastructure allowlist: ${file}`);
      }
    }
  }

  for (const p of paths) {
    const present = (p.files || []).filter((f) => systemPoolFiles.includes(f));
    if (present.length === 0) {
      violations.push(`allowlist path unused (no systemPool usage): ${p.id}`);
    }
  }
  for (const i of infra) {
    for (const f of i.files || []) {
      if (!infraUsages.includes(f)) {
        violations.push(`infrastructure entry unused (no LISTEN client): ${i.id} (${f})`);
      }
    }
  }
  if (paths.length > Number(allowlist.max_paths || 12)) {
    violations.push(`approved paths ${paths.length} exceed limit ${allowlist.max_paths || 12}`);
  }

  return {
    ok: violations.length === 0,
    path_count: paths.length,
    max_paths: Number(allowlist.max_paths || 12),
    system_pool_files: systemPoolFiles.sort(),
    infrastructure_files: [...new Set(infraUsages)].sort(),
    violations,
  };
}

function runAudit({ rootDir = DEFAULT_SRC, allowlist = readAllowlist() } = {}) {
  const sources = {};
  for (const rel of walk(rootDir)) {
    sources[rel] = fs.readFileSync(path.join(rootDir, rel), "utf8");
  }
  return auditSources(sources, allowlist);
}

if (require.main === module) {
  const report = runAudit();
  console.log(
    `systemPool audit: paths ${report.path_count}/${report.max_paths}, ` +
      `files ${report.system_pool_files.length}, infrastructure ${report.infrastructure_files.length}`
  );
  if (!report.ok) {
    for (const v of report.violations) console.error(`  - ${v}`);
    process.exit(1);
  }
  console.log("systemPool audit: OK");
}

module.exports = { auditSources, runAudit, readAllowlist, DEFAULT_SRC };

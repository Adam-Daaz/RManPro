"use strict";
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const url = process.env.DATABASE_URL_MIGRATE || process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL_MIGRATE or DATABASE_URL required");
  process.exit(1);
}
const outDir = process.env.BACKUP_DIR || path.join(process.cwd(), "backups");
fs.mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const file = path.join(outDir, `rman-${stamp}.dump`);
execFileSync("pg_dump", ["-Fc", "-d", url, "-f", file], { stdio: "inherit" });
console.log("backup written:", file);
// prune older than 14 days
for (const f of fs.readdirSync(outDir)) {
  const full = path.join(outDir, f);
  const age = Date.now() - fs.statSync(full).mtimeMs;
  if (age > 14 * 24 * 3600 * 1000) fs.rmSync(full, { force: true });
}

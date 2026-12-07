"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Client } = require("../backend/node_modules/pg");

const dir = path.join(__dirname, "..", "database");
const files = fs.readdirSync(dir).filter((f) => /^\d+_.*\.sql$/.test(f)).sort();

(async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    filename TEXT PRIMARY KEY, checksum TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  const applied = new Map(
    (await client.query("SELECT filename, checksum FROM schema_migrations")).rows.map((r) => [r.filename, r.checksum])
  );
  for (const file of files) {
    const sql = fs.readFileSync(path.join(dir, file), "utf8");
    const sum = crypto.createHash("sha256").update(sql).digest("hex");
    const recorded = applied.get(file);
    if (recorded) {
      if (recorded !== sum) throw new Error(`${file} changed after being applied`);
      console.log("=", file);
      continue;
    }
    console.log("+ applying", file);
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (filename, checksum) VALUES ($1,$2)", [file, sum]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw new Error(`${file}: ${err.message}`);
    }
  }
  await client.end();
  console.log("migrations complete");
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});

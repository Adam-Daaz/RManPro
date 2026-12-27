"use strict";
const { execFileSync } = require("child_process");

const url = process.env.DATABASE_URL_MIGRATE || process.env.DATABASE_URL;
const file = process.argv[2];
if (!url || !file) {
  console.error("usage: node db-restore.js <dump-file>  (DATABASE_URL_MIGRATE set)");
  process.exit(1);
}
execFileSync("pg_restore", ["--clean", "--if-exists", "-d", url, file], { stdio: "inherit" });
console.log("restore complete");

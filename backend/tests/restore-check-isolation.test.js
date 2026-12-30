"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..", "..");
const SCRIPT = path.join(ROOT, "deployment", "restore-check.sh");

describe("restore drill tenant isolation (Phase 20)", () => {
  it("checks every tenant table from the catalog, not a fixed short list", () => {
    const source = fs.readFileSync(SCRIPT, "utf8");
    expect(source).toContain("information_schema.columns");
    expect(source).toContain("column_name = 'restaurant_id'");
    expect(source).toContain("TENANT_TABLES");
    expect(source).toContain("LEFT JOIN restaurants r ON r.id = x.restaurant_id");
    // The old check only looked at orders.
    expect(source).not.toContain("FROM orders o LEFT JOIN restaurants r ON r.id = o.restaurant_id");
  });

  it("allows a NULL restaurant_id only in the named tables", () => {
    const source = fs.readFileSync(SCRIPT, "utf8");
    expect(source).toContain('NULL_TENANT_TABLES="error_log login_attempts"');
    // Every other tenant table treats a NULL restaurant_id as an orphan.
    expect(source).toContain('ORPHAN_WHERE="r.id IS NULL"');
  });

  it("is valid POSIX shell", () => {
    expect(() => execFileSync("sh", ["-n", SCRIPT], { stdio: "pipe" })).not.toThrow();
  });
});

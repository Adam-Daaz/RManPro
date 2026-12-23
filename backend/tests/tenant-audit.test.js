"use strict";

// Re-runs the static tenant audit inside Jest so a missing allowlist entry
// fails the build the same way the CLI does. Phase 8 of plan-tenant-isolation.md.
//
// This test does not need the database: it is a pure static scan of the source
// tree.

const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

function runAudit(extraArgs) {
  return execSync("node " + path.join(__dirname, "..", "scripts", "tenant-audit.js") + " " + extraArgs, {
    cwd: __dirname,
    stdio: "pipe",
    encoding: "utf8",
    env: { ...process.env, TENANT_AUDIT_NO_WRITE: "1" },
  });
}

test("the static tenant audit passes with the real source tree", () => {
  runAudit("--pass");
});

test("the gate fails on a deliberately unscoped statement (Phase 8 check)", () => {
  // The audit reads a fixed source list, so the probe has to live inside it.
  // The temporary copy is removed afterwards, so a run leaves the tree clean.
  const file = path.join(__dirname, "..", "src", "controllers", "tenant-audit-probe.js");
  const existed = fs.existsSync(file);
  const original = existed ? fs.readFileSync(file, "utf8") : null;
  try {
    fs.writeFileSync(file, JSON.stringify("SELECT id, name FROM restaurants"));
    let failed = false;
    try {
      runAudit("--pass");
    } catch (err) {
      failed = String(err.stdout || "").includes("not allowlisted") || err.status === 1;
    }
    if (!failed) throw new Error("expected the audit to fail on the probe; it exited 0");
  } finally {
    if (original === null) {
      fs.unlinkSync(file);
    } else {
      fs.writeFileSync(file, original);
    }
  }
});

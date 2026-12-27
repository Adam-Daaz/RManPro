"use strict";

/**
 * Phase 5 item 6: systemPool governance gate.
 * The real source passes with at most 12 approved paths; an unknown file that
 * uses systemPool fails the audit.
 */

const { runAudit, auditSources, readAllowlist } = require("../scripts/system-pool-audit");

describe("systemPool audit", () => {
  it("passes on the real source with at most 12 approved paths", () => {
    const report = runAudit();
    expect(report.ok).toBe(true);
    expect(report.path_count).toBeLessThanOrEqual(12);
    expect(report.path_count).toBe(report.max_paths);
    expect(report.violations).toEqual([]);
    expect(report.system_pool_files).not.toContain("services/metrics-flusher.js");
    expect(report.infrastructure_files).toContain("ws/fanout.js");
  });

  it("fails when a new file uses systemPool outside the allowlist", () => {
    const allowlist = readAllowlist();
    const sources = {
      "db/pool.js": "systemPool.query('SELECT 1')",
      "ws/fanout.js": "const c = new pg.Client({}); c.query('LISTEN x');",
      "controllers/rogue.js": "const { systemPool } = require('../db/system-pool'); systemPool.query('SELECT * FROM restaurants');",
    };
    const report = auditSources(sources, allowlist);
    expect(report.ok).toBe(false);
    expect(report.violations).toContain("systemPool used outside the allowlist: controllers/rogue.js");
  });

  it("fails when a new dedicated LISTEN client is not listed as infrastructure", () => {
    const allowlist = readAllowlist();
    const sources = {
      "db/pool.js": "systemPool.query('SELECT 1')",
      "ws/fanout.js": "const c = new pg.Client({}); c.query('LISTEN x');",
      "lib/rogue-listener.js": "const c = new pg.Client({}); c.query('LISTEN other');",
    };
    const report = auditSources(sources, allowlist);
    expect(report.ok).toBe(false);
    expect(report.violations.some((v) => v.includes("lib/rogue-listener.js"))).toBe(true);
  });
});

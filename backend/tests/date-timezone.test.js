"use strict";

// The reports cut days in the Riyadh day. Tests must not depend on the machine
// timezone or on a UTC day boundary, otherwise CI goes red after 21:00 UTC.

const fs = require("node:fs");
const path = require("node:path");
const { adminPool } = require("./helpers/db");
const { REPORT_TIME_ZONE, riyadhDay } = require("./helpers/riyadh-day");

afterAll(async () => {
  await adminPool.end();
});

describe("Riyadh day and test timezone", () => {
  it("runs the test process in Asia/Riyadh", () => {
    expect(process.env.TZ).toBe(REPORT_TIME_ZONE);
    expect(new Date("2026-12-26T22:00:00Z").getTimezoneOffset()).toBe(-180);
  });

  it("computes the day boundary in Riyadh, not UTC", () => {
    expect(riyadhDay(new Date("2026-12-26T20:59:00Z"))).toBe("2026-12-26");
    expect(riyadhDay(new Date("2026-12-26T21:00:00Z"))).toBe("2026-12-27");
  });

  it("sets the database session timezone to Asia/Riyadh", async () => {
    const tz = await adminPool.query("SHOW TimeZone");
    expect(tz.rows[0].TimeZone).toBe(REPORT_TIME_ZONE);
    const day = await adminPool.query("SELECT CURRENT_DATE::text AS d");
    expect(day.rows[0].d).toBe(riyadhDay());
  });

  it("blocks new local-date constructors in test files", () => {
    const forbidden = [
      /new Date\(\)\.toISOString\(\)\.slice\(0,\s*10\)/,
      /new Date\(\)\.getFullYear\(/,
      /\.getMonth\(\)/,
      /\.getDate\(\)/,
    ];
    // Tests may be added here only with a reason: file name -> reason.
    const allowlist = new Map();
    const testsDir = path.join(__dirname);
    const failures = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!entry.name.endsWith(".test.js") && !entry.name.endsWith(".js")) continue;
        const rel = path.relative(testsDir, full);
        if (rel === path.join("helpers", "riyadh-day.js")) continue;
        if (!rel.endsWith(".test.js")) continue;
        if (allowlist.has(rel)) continue;
        const text = fs.readFileSync(full, "utf8");
        for (const pattern of forbidden) {
          if (pattern.test(text)) failures.push(`${rel}: ${pattern}`);
        }
      }
    };
    walk(testsDir);
    expect(failures).toEqual([]);
  });
});

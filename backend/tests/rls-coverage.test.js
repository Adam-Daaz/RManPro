"use strict";

// Phase 10: RLS coverage test, report mode.
//
// Every base table that has a restaurant_id column must have Row-Level
// Security enabled and forced, except a named exception with a reason.
// Today every tenant table is missing RLS, so this test prints the real gap
// list and passes (report mode). Phase 16 turns it strict with
// RLS_COVERAGE_STRICT=1, which makes a remaining gap fail the build.
//
// Needs a database (run with the normal test suite).

const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

const STRICT = process.env.RLS_COVERAGE_STRICT === "1";

// Explicit exceptions: table name and a one-line reason. Empty today: every
// base table with restaurant_id must have RLS enabled and forced.
const EXCEPTIONS = [];

afterAll(async () => {
  await pool.end();
});

describe("Phase 10: RLS coverage (report mode)", () => {
  it("reports every tenant table without RLS enabled and forced", async () => {
    const res = await pool.query(
      `SELECT c.relname AS table_name,
              c.relrowsecurity AS rls_enabled,
              c.relforcerowsecurity AS rls_forced
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p')
          AND EXISTS (
            SELECT 1 FROM information_schema.columns col
             WHERE col.table_schema = 'public'
               AND col.table_name = c.relname
               AND col.column_name = 'restaurant_id'
          )
        ORDER BY c.relname`
    );

    const exceptionMap = new Map();
    for (const entry of EXCEPTIONS) {
      if (!entry.table || !entry.reason || !entry.reason.trim()) {
        throw new Error("each RLS exception needs a table name and a reason");
      }
      exceptionMap.set(entry.table, entry.reason);
    }

    const known = new Set(res.rows.map((row) => row.table_name));
    const unknown = [...exceptionMap.keys()].filter((table) => !known.has(table));
    expect(unknown).toEqual([]);

    const gaps = [];
    const covered = [];
    for (const row of res.rows) {
      const ok = row.rls_enabled && row.rls_forced;
      if (ok) covered.push(row.table_name);
      else if (exceptionMap.has(row.table_name)) continue;
      else {
        gaps.push({
          table: row.table_name,
          enabled: row.rls_enabled,
          forced: row.rls_forced,
        });
      }
    }

    // The report is printed on purpose in report mode.
    console.log(
      `RLS coverage report (Phase 10): ${res.rows.length} tenant tables, ` +
        `${covered.length} covered, ${gaps.length} gaps, ${exceptionMap.size} exceptions`
    );
    for (const gap of gaps) {
      console.log(
        `  GAP ${gap.table}: RLS=${gap.enabled ? "on" : "off"} FORCE=${gap.forced ? "on" : "off"}`
      );
    }

    if (STRICT) {
      expect(gaps).toEqual([]);
    } else {
      // Report only: every table is expected to be a gap until Stage E.
      expect(gaps.length).toBe(res.rows.length - covered.length - exceptionMap.size);
    }
  });
});

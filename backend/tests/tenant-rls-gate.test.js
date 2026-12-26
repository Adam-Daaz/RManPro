"use strict";

/**
 * RLS gate (Phase 4, item 1): a table with restaurant_id and without RLS or a
 * tenant policy must fail the gate. The current schema must already pass.
 */

const { adminPool } = require("./helpers/db");
const { checkRls } = require("../scripts/tenant-rls-gate");

const pool = adminPool;

afterAll(async () => {
  await pool.end();
});

describe("tenant RLS gate", () => {
  it("passes on the migrated schema", async () => {
    const result = await checkRls(pool);
    expect(result.tables).toBeGreaterThan(0);
    expect(result.missing).toEqual([]);
  });

  it("flags a table with restaurant_id and no RLS until a tenant policy is added", async () => {
    await pool.query("DROP TABLE IF EXISTS rls_gate_probe");
    await pool.query("CREATE TABLE rls_gate_probe (id serial primary key, restaurant_id uuid)");
    try {
      const before = await checkRls(pool);
      expect(before.missing).toEqual([
        { table: "rls_gate_probe", problems: ["rls disabled", "rls not forced", "no tenant policy"] },
      ]);

      await pool.query("ALTER TABLE rls_gate_probe ENABLE ROW LEVEL SECURITY");
      await pool.query("ALTER TABLE rls_gate_probe FORCE ROW LEVEL SECURITY");
      await pool.query(
        `CREATE POLICY tenant_isolation ON rls_gate_probe FOR ALL
         USING (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid)
         WITH CHECK (restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid)`
      );

      const after = await checkRls(pool);
      expect(after.missing).toEqual([]);
      expect(after.ok).toContain("rls_gate_probe");
    } finally {
      await pool.query("DROP TABLE IF EXISTS rls_gate_probe");
    }
  });
});

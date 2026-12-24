"use strict";

// Phase 12: the API pool runs as rman_app and carries the tenant in
// app.restaurant_id through AsyncLocalStorage.

const { pool } = require("../src/db/pool");
const { runWithTenant, getTenantId } = require("../src/db/tenant-context");

const TENANT_A = "a0000000-0000-0000-0000-000000000001";
const TENANT_B = "b0000000-0000-0000-0000-000000000002";

afterAll(async () => {
  await pool.end();
});

describe("Phase 12: tenant context in the pool", () => {
  it("connects as rman_app without superuser or RLS bypass", async () => {
    const res = await pool.query(
      `SELECT current_user::text AS role,
              (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_super,
              (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypass_rls`
    );
    expect(res.rows[0].role).toBe("rman_app");
    expect(res.rows[0].is_super).toBe(false);
    expect(res.rows[0].bypass_rls).toBe(false);
  });

  it("sets app.restaurant_id inside the context and clears it outside", async () => {
    expect(getTenantId()).toBeNull();
    const outside = await pool.query("SELECT current_setting('app.restaurant_id', true) AS rid");
    expect(outside.rows[0].rid || "").toBe("");

    const inside = await runWithTenant(TENANT_A, async () => {
      expect(getTenantId()).toBe(TENANT_A);
      const first = await pool.query("SELECT current_setting('app.restaurant_id', true) AS rid");
      const second = await pool.query("SELECT current_setting('app.restaurant_id', true) AS rid");
      return [first.rows[0].rid, second.rows[0].rid];
    });
    expect(inside).toEqual([TENANT_A, TENANT_A]);
    expect(getTenantId()).toBeNull();
  });

  it("sets the tenant before BEGIN, keeps it after ROLLBACK, and clears on release", async () => {
    await runWithTenant(TENANT_B, async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const begun = await client.query("SELECT current_setting('app.restaurant_id', true) AS rid");
        expect(begun.rows[0].rid).toBe(TENANT_B);
        await client.query("ROLLBACK");
        const afterRollback = await client.query(
          "SELECT current_setting('app.restaurant_id', true) AS rid"
        );
        expect(afterRollback.rows[0].rid).toBe(TENANT_B);
      } finally {
        client.release();
      }
    });

    const after = await pool.query("SELECT current_setting('app.restaurant_id', true) AS rid");
    expect(after.rows[0].rid || "").toBe("");
  });

  it("keeps interleaved requests of two tenants apart", async () => {
    const read = (tenant) =>
      runWithTenant(tenant, async () => {
        const first = await pool.query("SELECT current_setting('app.restaurant_id', true) AS rid");
        await new Promise((resolve) => setImmediate(resolve));
        const second = await pool.query("SELECT current_setting('app.restaurant_id', true) AS rid");
        return [first.rows[0].rid, second.rows[0].rid];
      });

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => (i % 2 === 0 ? read(TENANT_A) : read(TENANT_B)))
    );
    results.forEach((pair, i) => {
      const expected = i % 2 === 0 ? TENANT_A : TENANT_B;
      expect(pair).toEqual([expected, expected]);
    });
  });
});

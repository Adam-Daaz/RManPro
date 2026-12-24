"use strict";

const { pool } = require("../src/db/pool");
const { runWithTenant } = require("../src/db/tenant-context");

describe("tenant fail-closed (Phase 17)", () => {
  afterAll(async () => {
    await pool.end();
  });

  it("a read with no tenant context returns zero rows", async () => {
    await runWithTenant(null, async () => {
      const result = await pool.query("SELECT COUNT(*)::int AS c FROM menu_items");
      expect(result.rows[0].c).toBe(0);
    });
  });

  it("a write with no tenant context is rejected", async () => {
    await runWithTenant(null, async () => {
      await expect(
        pool.query(
          "INSERT INTO categories (restaurant_id, name) VALUES ($1, $2)",
          ["a0000000-0000-0000-0000-000000000001", "fail-closed-probe"]
        )
      ).rejects.toThrow();
    });
  });
});

"use strict";

process.env.PG_POOL_MAX = "2";

const { pool } = require("../src/db/pool");
const { runWithTenant } = require("../src/db/tenant-context");
const { adminPool } = require("./helpers/db");

describe("tenant pool bleed (Phase 17)", () => {
  let tenantA;
  let tenantB;
  let countA;
  let countB;

  beforeAll(async () => {
    const result = await adminPool.query(
      "SELECT restaurant_id, COUNT(*)::int AS c FROM menu_items GROUP BY restaurant_id ORDER BY c DESC LIMIT 2"
    );
    tenantA = result.rows[0].restaurant_id;
    tenantB = result.rows[1].restaurant_id;
    countA = result.rows[0].c;
    countB = result.rows[1].c;
  });

  afterAll(async () => {
    await pool.end();
    await adminPool.end();
  });

  it("50 interleaved requests never return the other tenant's rows", async () => {
    const errors = [];
    for (let i = 0; i < 50; i++) {
      const [resA, resB] = await Promise.all([
        runWithTenant(tenantA, () =>
          pool.query("SELECT COUNT(*)::int AS c FROM menu_items")
        ),
        runWithTenant(tenantB, () =>
          pool.query("SELECT COUNT(*)::int AS c FROM menu_items")
        ),
      ]);
      if (resA.rows[0].c !== countA) {
        errors.push(`iter ${i}: tenant A got ${resA.rows[0].c}, expected ${countA}`);
      }
      if (resB.rows[0].c !== countB) {
        errors.push(`iter ${i}: tenant B got ${resB.rows[0].c}, expected ${countB}`);
      }
    }
    expect(errors).toEqual([]);
  });
});

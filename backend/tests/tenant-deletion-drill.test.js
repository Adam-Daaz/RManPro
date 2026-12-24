"use strict";

const { adminPool } = require("./helpers/db");
const pool = adminPool;
const {
  seedLeakTenants,
  cleanupLeakTenants,
  removeLeakTenant,
  IDS,
} = require("./helpers/seed-tenant");

jest.setTimeout(180000);

const TENANT_A = IDS.a.restaurant;
const TENANT_B = IDS.b.restaurant;

async function tenantTables() {
  const { rows } = await pool.query(
    `SELECT c.table_name
       FROM information_schema.columns c
       JOIN information_schema.tables t
         ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = 'public'
        AND c.column_name = 'restaurant_id'
        AND t.table_type = 'BASE TABLE'
      ORDER BY c.table_name`
  );
  return rows.map((r) => r.table_name).filter((t) => t !== "schema_migrations");
}

async function countFor(tenantId, table) {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS c FROM "${table}" WHERE restaurant_id = $1`,
    [tenantId]
  );
  return rows[0].c;
}

let beforeB = {};

beforeAll(async () => {
  await pool.query("SELECT 1");
  await seedLeakTenants();
  const tables = await tenantTables();
  for (const t of tables) beforeB[t] = await countFor(TENANT_B, t);
}, 120000);

afterAll(async () => {
  await cleanupLeakTenants();
  await pool.end();
});

describe("tenant deletion drill", () => {
  it("removes all rows for tenant A", async () => {
    await removeLeakTenant(pool, TENANT_A);
    const tables = await tenantTables();
    for (const t of tables) {
      expect(await countFor(TENANT_A, t)).toBe(0);
    }
  });

  it("leaves tenant B counts unchanged", async () => {
    const tables = await tenantTables();
    for (const t of tables) {
      expect(await countFor(TENANT_B, t)).toBe(beforeB[t]);
    }
  });

  it("removes the tenant A restaurant row", async () => {
    const { rows } = await pool.query("SELECT id FROM restaurants WHERE id = $1", [TENANT_A]);
    expect(rows.length).toBe(0);
  });

  it("keeps the tenant B restaurant row", async () => {
    const { rows } = await pool.query("SELECT id FROM restaurants WHERE id = $1", [TENANT_B]);
    expect(rows.length).toBe(1);
  });
});

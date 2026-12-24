"use strict";

const { adminPool } = require("./helpers/db");
const pool = adminPool;
const { seedLeakTenants, cleanupLeakTenants, IDS } = require("./helpers/seed-tenant");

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

async function deleteTenantA() {
  const client = await pool.connect();
  try {
    await client.query("SET session_replication_role = replica");
    await client.query("DELETE FROM order_item_status_log WHERE restaurant_id = $1", [TENANT_A]);
    await client.query("DELETE FROM order_status_log WHERE restaurant_id = $1", [TENANT_A]);

    const childFilters = {
      checklist_items: "checklist_id IN (SELECT id FROM checklists WHERE restaurant_id = $1)",
      checklist_run_items: "run_id IN (SELECT id FROM checklist_runs WHERE restaurant_id = $1)",
      inventory_count_items: "count_id IN (SELECT id FROM inventory_counts WHERE restaurant_id = $1)",
      inventory_transfer_items: "transfer_id IN (SELECT id FROM inventory_transfers WHERE restaurant_id = $1)",
      purchase_order_items: "purchase_order_id IN (SELECT id FROM purchase_orders WHERE restaurant_id = $1)",
      mfa_recovery_codes: "staff_id IN (SELECT id FROM staff WHERE restaurant_id = $1)",
    };
    for (const [table, where] of Object.entries(childFilters)) {
      await client.query(`DELETE FROM ${table} WHERE ${where}`, [TENANT_A]);
    }

    const tables = await tenantTables();
    for (const table of tables) {
      await client.query(`DELETE FROM "${table}" WHERE restaurant_id = $1`, [TENANT_A]);
    }
    await client.query("DELETE FROM restaurants WHERE id = $1", [TENANT_A]);
    await client.query("RESET session_replication_role");
  } finally {
    client.release();
  }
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
    await deleteTenantA();
    const tables = await tenantTables();
    for (const t of tables) {
      const c = await countFor(TENANT_A, t);
      expect(c).toBe(0);
    }
  });

  it("leaves tenant B counts unchanged", async () => {
    const tables = await tenantTables();
    for (const t of tables) {
      const c = await countFor(TENANT_B, t);
      expect(c).toBe(beforeB[t]);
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

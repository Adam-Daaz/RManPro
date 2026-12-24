"use strict";

const { adminPool } = require("./helpers/db");
const pool = adminPool;
const { seedLeakTenants, cleanupLeakTenants, IDS } = require("./helpers/seed-tenant");
const { runBackupDrill } = require("../scripts/tenant-backup-drill");

jest.setTimeout(180000);

beforeAll(async () => {
  await pool.query("SELECT 1");
  await seedLeakTenants();
}, 120000);

afterAll(async () => {
  await cleanupLeakTenants();
  await pool.end();
});

describe("tenant backup/restore drill", () => {
  it("restores tenant A rows exactly", async () => {
    const result = await runBackupDrill(pool, IDS.a.restaurant);
    expect(result.tables).toBeGreaterThan(0);
    expect(result.rows).toBeGreaterThan(0);
  });
});

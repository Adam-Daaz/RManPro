"use strict";

const { adminPool } = require("./helpers/db");
const pool = adminPool;
const { seedLeakTenants, cleanupLeakTenants, IDS } = require("./helpers/seed-tenant");
const {
  runBackupDrill,
  assertBackupClean,
  isolationSummary,
} = require("../scripts/tenant-backup-drill");
const { MARKER_A, MARKER_B } = require("./helpers/seed-tenant");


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
  it("restores tenant A rows exactly and the backup holds no tenant B marker", async () => {
    const result = await runBackupDrill(pool, IDS.a.restaurant, {
      otherTenantIds: [IDS.b.restaurant],
      markers: [MARKER_B],
    });
    expect(result.tables).toBeGreaterThan(0);
    expect(result.rows).toBeGreaterThan(0);
    expect(result.isolation.clean).toBe(true);
    expect(result.isolation.foreign_hits).toBe(0);
    expect(result.isolation.checked_against).toEqual(
      expect.arrayContaining([IDS.b.restaurant, MARKER_B])
    );
  });

  it("fails the isolation check when a row from tenant B leaks into the backup", () => {
    const polluted = {
      orders: [
        { id: "order-1", restaurant_id: IDS.a.restaurant, notes: `${MARKER_A} ok` },
        { id: IDS.b.order, restaurant_id: IDS.b.restaurant, notes: `${MARKER_B} leak` },
      ],
    };
    const summary = isolationSummary(polluted, IDS.a.restaurant, {
      otherTenantIds: [IDS.b.restaurant],
      markers: [MARKER_B],
    });
    expect(summary.clean).toBe(false);
    expect(summary.foreign_hits).toBeGreaterThan(0);
    expect(() =>
      assertBackupClean(polluted, IDS.a.restaurant, {
        otherTenantIds: [IDS.b.restaurant],
        markers: [MARKER_B],
      })
    ).toThrow(/backup isolation failed/);
  });
});

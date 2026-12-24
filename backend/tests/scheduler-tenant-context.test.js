"use strict";

const { seedLeakTenants, cleanupLeakTenants } = require("./helpers/seed-tenant");

jest.setTimeout(120000);

beforeAll(async () => {
  await seedLeakTenants();
}, 60000);

afterAll(async () => {
  await cleanupLeakTenants();
});

describe("scheduler tenant context", () => {
  it("runExpirySweep completes", async () => {
    const { runExpirySweep } = require("../src/controllers/inventory");
    await expect(runExpirySweep()).resolves.toBeUndefined();
  });

  it("runAlertSweep completes", async () => {
    const { runAlertSweep } = require("../src/services/manager-alerts");
    await expect(runAlertSweep()).resolves.toBeDefined();
  });

  it("markNoShows completes", async () => {
    const { markNoShows } = require("../src/controllers/reservations");
    await expect(markNoShows()).resolves.toBeDefined();
  });
});

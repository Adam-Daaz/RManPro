"use strict";

const { notifyLowStock, resetThrottle } = require("../src/services/alerts");

beforeEach(() => resetThrottle());

describe("low-stock alert throttle", () => {
  it("runs for two tenants without throwing", async () => {
    await expect(notifyLowStock("tenant-a", [{ id: "item-1" }])).resolves.toBeDefined();
    await expect(notifyLowStock("tenant-b", [{ id: "item-1" }])).resolves.toBeDefined();
  });
});

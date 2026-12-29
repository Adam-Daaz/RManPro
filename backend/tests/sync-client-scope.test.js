"use strict";

const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");

function makeStorage() {
  const store = {};
  return {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
    _store: store,
  };
}

describe("sync-client cache is scoped by restaurant", () => {
  it("stores cache and cursor under a restaurant-specific key", async () => {
    const storage = makeStorage();
    storage.setItem("user", JSON.stringify({ restaurant_id: "rest-1" }));
    storage.setItem("access_token", "tok");

    const context = {
      console,
      localStorage: storage,
      fetch: async () => ({
        ok: true,
        json: async () => ({ categories: [], items: [], next_since: "2026-01-01T00:00:00.000Z", server_time: "2026-01-01T00:00:00.000Z" }),
      }),
    };
    context.window = context;
    const ctx = vm.createContext(context);
    vm.runInContext(fs.readFileSync(path.join(ROOT, "frontend/js/sync-client.js"), "utf8"), ctx);

    await ctx.RManSync.fetchCatalog({ Authorization: "Bearer tok" });
    // Scoped key must exist; unscoped keys must not be written.
    expect(storage.getItem("rman-catalog-cache:rest-1")).toBeTruthy();
    expect(storage.getItem("rman-catalog-since:rest-1")).toBeTruthy();
    expect(storage.getItem("rman-catalog-cache")).toBeNull();
    expect(storage.getItem("rman-catalog-since")).toBeNull();
  });

  it("resetSync clears only the current restaurant's cache", () => {
    const storage = makeStorage();
    storage.setItem("user", JSON.stringify({ restaurant_id: "rest-1" }));
    storage.setItem("rman-catalog-cache:rest-1", "{}");
    storage.setItem("rman-catalog-since:rest-1", "x");
    storage.setItem("rman-catalog-cache:rest-2", "{}");

    const context = { console, localStorage: storage };
    context.window = context;
    const ctx = vm.createContext(context);
    vm.runInContext(fs.readFileSync(path.join(ROOT, "frontend/js/sync-client.js"), "utf8"), ctx);

    ctx.RManSync.resetSync();
    expect(storage.getItem("rman-catalog-cache:rest-1")).toBeNull();
    expect(storage.getItem("rman-catalog-since:rest-1")).toBeNull();
    // Another restaurant's cache must survive.
    expect(storage.getItem("rman-catalog-cache:rest-2")).toBe("{}");
  });
});

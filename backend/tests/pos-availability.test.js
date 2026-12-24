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
  };
}

function makeEl() {
  return {
    style: {},
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {},
    appendChild() {},
    querySelectorAll() { return []; },
    setAttribute() {},
    innerHTML: "",
    textContent: "",
    disabled: false,
  };
}

describe("POS live availability on an /api/menu menu", () => {
  it("marks the item sold out instead of clearing the list", async () => {
    const storage = makeStorage();
    storage.setItem("access_token", "tok");

    const elements = new Map();
    const rendered = [];
    function getEl(id) {
      if (!elements.has(id)) {
        if (id === "menuList") {
          const el = makeEl();
          el.appendChild = (child) => { rendered.push(child.textContent); };
          elements.set(id, el);
        } else {
          elements.set(id, makeEl());
        }
      }
      return elements.get(id);
    }

    const context = {
      console,
      localStorage: storage,
      setTimeout: () => {},
      setInterval: () => 0,
      addEventListener: () => {},
      WebSocket: function () {
        const s = { onmessage: null, onclose: null };
        context.__socket = s;
        return s;
      },
      navigator: { onLine: true },
      location: { protocol: "http:", host: "localhost", href: "" },
      URLSearchParams: global.URLSearchParams,
      URL: global.URL,
      fetch: async (url) => {
        if (String(url).includes("/api/tables")) {
          return { ok: true, json: async () => ({ tables: [] }) };
        }
        if (String(url).includes("/api/menu")) {
          return {
            ok: true,
            json: async () => ({
              categories: [
                { id: "c1", name: "Main", items: [{ id: "i1", name: "Burger", price: 10, is_available: true }] },
              ],
            }),
          };
        }
        // Sync catalog fails so loadMenu falls back to /api/menu.
        return { ok: false, json: async () => ({}) };
      },
    };
    context.window = context;
    context.document = { getElementById: getEl, createElement: makeEl, querySelectorAll: () => [], addEventListener() {}, visibilityState: "visible", body: { prepend() {} } };
    context.global = context;

    const ctx = vm.createContext(context);

    // The page loads i18n first; POS strings now come from that dictionary.
    vm.runInContext(fs.readFileSync(path.join(ROOT, "frontend/js/i18n.js"), "utf8"), ctx);
    ctx.window.RManI18n = ctx.RManI18n;
    vm.runInContext(fs.readFileSync(path.join(ROOT, "frontend/js/sync-client.js"), "utf8"), ctx);
    vm.runInContext(fs.readFileSync(path.join(ROOT, "frontend/js/offline-queue.js"), "utf8"), ctx);
    ctx.window.RManSync = ctx.RManSync;
    ctx.window.OfflineQueue = ctx.OfflineQueue;

    vm.runInContext(fs.readFileSync(path.join(ROOT, "frontend/js/pos.js"), "utf8"), ctx);

    await ctx.loadMenu();
    rendered.length = 0;

    ctx.__socket.onmessage({
      data: JSON.stringify({ type: "menu.item.availability", item_id: "i1", is_available: false }),
    });

    expect(rendered).toContain("Burger — نفدت");
  });
});

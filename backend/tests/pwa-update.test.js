"use strict";

/**
 * The POS service worker must not keep serving old files after a deploy.
 * Its cache name comes from the version in the registration URL; a new version
 * deletes the old caches; pages are network first; API answers are never cached.
 */

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const OfflineQueue = require("../../frontend/js/offline-queue.js");

const ROOT = path.join(__dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function loadSw(version, options = {}) {
  const listeners = {};
  const cachesStore = new Map();
  let skipWaitingCalls = 0;
  let claimed = 0;
  let fetchCalls = 0;

  const keyOf = (request) => {
    const raw = typeof request === "string" ? request : request.url;
    return raw.startsWith("/") ? `https://app.test${raw}` : raw;
  };
  const cacheApi = (name) => {
    const map = cachesStore.get(name);
    return {
      addAll: async (entries) => {
        for (const entry of entries) map.set(keyOf(entry), { ok: true, url: keyOf(entry) });
      },
      put: async (request, response) => {
        map.set(keyOf(request), response);
      },
      match: async (request) => map.get(keyOf(request)),
    };
  };
  const caches = {
    open: async (name) => {
      if (!cachesStore.has(name)) cachesStore.set(name, new Map());
      return cacheApi(name);
    },
    keys: async () => Array.from(cachesStore.keys()),
    delete: async (name) => cachesStore.delete(name),
    match: async (request) => {
      for (const map of cachesStore.values()) {
        if (map.has(keyOf(request))) return map.get(keyOf(request));
      }
      return undefined;
    },
  };

  for (const [name, data] of Object.entries(options.seedCaches || {})) {
    cachesStore.set(name, new Map(Object.entries(data).map(([k, v]) => [keyOf(k), v])));
  }

  const self = {
    location: { href: `https://app.test/sw.js?v=${version}`, origin: "https://app.test" },
    addEventListener: (type, fn) => {
      listeners[type] = listeners[type] || [];
      listeners[type].push(fn);
    },
    skipWaiting: () => {
      skipWaitingCalls += 1;
      return Promise.resolve();
    },
    clients: {
      claim: () => {
        claimed += 1;
        return Promise.resolve();
      },
    },
  };

  const context = vm.createContext({
    self,
    caches,
    URL,
    fetch: (request) => {
      fetchCalls += 1;
      if (options.offline) return Promise.reject(new Error("offline"));
      return Promise.resolve({
        ok: true,
        status: 200,
        clone() {
          return this;
        },
        url: keyOf(request),
      });
    },
  });
  vm.runInContext(read("frontend/sw.js"), context);

  const dispatch = async (type, event) => {
    const waits = [];
    const responds = [];
    const evt = {
      ...event,
      waitUntil: (p) => waits.push(p),
      respondWith: (p) => responds.push(p),
    };
    for (const fn of listeners[type] || []) fn(evt);
    await Promise.all(waits.map((p) => Promise.resolve(p).catch(() => {})));
    if (!responds.length) return undefined;
    return Promise.resolve(responds[0]).catch(() => undefined);
  };

  return {
    dispatch,
    cachesStore,
    fetchCalls: () => fetchCalls,
    skipWaitingCalls: () => skipWaitingCalls,
    claimed: () => claimed,
  };
}

describe("POS service worker update flow", () => {
  it("names the cache after the version in its registration URL", async () => {
    const sw = loadSw("0.917.0");
    await sw.dispatch("install", {});
    expect(sw.cachesStore.has("rman-pos-0.917.0")).toBe(true);
    const cache = sw.cachesStore.get("rman-pos-0.917.0");
    expect(cache.has("https://app.test/pos.html")).toBe(true);
    expect(cache.has("https://app.test/js/pos.js")).toBe(true);
  });

  it("deletes old POS caches on activate and keeps other caches", async () => {
    const sw = loadSw("0.917.0", {
      seedCaches: {
        "rman-pos-0.916.0": { "/js/pos.js": { ok: true } },
        "rman-pos-v1": { "/js/pos.js": { ok: true } },
        "other-app": { "/x": { ok: true } },
      },
    });
    await sw.dispatch("activate", {});
    expect(sw.cachesStore.has("rman-pos-0.916.0")).toBe(false);
    expect(sw.cachesStore.has("rman-pos-v1")).toBe(false);
    expect(sw.cachesStore.has("other-app")).toBe(true);
    expect(sw.claimed()).toBe(1);
  });

  it("serves pages network first and falls back to the cache when offline", async () => {
    const online = loadSw("0.917.0");
    const pageReq = { method: "GET", url: "https://app.test/pos.html", mode: "navigate" };
    const res = await online.dispatch("fetch", { request: pageReq });
    expect(res && res.status).toBe(200);

    const offline = loadSw("0.917.0", {
      offline: true,
      seedCaches: {
        "rman-pos-0.917.0": {
          "/pos.html": { ok: true, body: "cached-pos" },
          "/js/pos.js": { ok: true, body: "cached-js" },
        },
      },
    });
    const cached = await offline.dispatch("fetch", { request: pageReq });
    expect(cached.body).toBe("cached-pos");

    const other = await offline.dispatch("fetch", {
      request: { method: "GET", url: "https://app.test/tables-qr.html", mode: "navigate" },
    });
    expect(other.body).toBe("cached-pos");
  });

  it("never caches API answers", async () => {
    const sw = loadSw("0.917.0");
    const res = await sw.dispatch("fetch", {
      request: { method: "GET", url: "https://app.test/api/menu", mode: "cors" },
    });
    expect(res).toBeUndefined();
    expect(sw.fetchCalls()).toBe(0);
  });

  it("activates a waiting worker only when the page asks", async () => {
    const sw = loadSw("0.917.0");
    expect(sw.skipWaitingCalls()).toBe(0);
    await sw.dispatch("message", { data: { type: "SKIP_WAITING" } });
    expect(sw.skipWaitingCalls()).toBe(1);
  });

  it("registers the worker with the app version and offers a reload", () => {
    const pos = read("frontend/js/pos.js");
    expect(pos).toContain("/sw.js?v=");
    expect(pos).toContain("/api/version");
    expect(pos).toContain("controllerchange");
    expect(pos).toContain("updatefound");
    expect(pos).toContain("SKIP_WAITING");
    expect(pos).toContain("update_available");
  });

  it("has the update message in Arabic, English and Urdu", () => {
    const i18n = read("frontend/js/i18n.js");
    for (const key of ["update_available", "update_reload"]) {
      const matches = i18n.match(new RegExp(`\\b${key}:`, "g")) || [];
      expect(matches.length).toBe(3);
    }
  });
});

describe("offline sale is sent once after reconnect", () => {
  it("enqueues one entry for a repeated client key and processes it once", async () => {
    const storage = {};
    const previous = global.localStorage;
    global.localStorage = {
      getItem: (k) => (k in storage ? storage[k] : null),
      setItem: (k, v) => {
        storage[k] = String(v);
      },
      removeItem: (k) => {
        delete storage[k];
      },
    };
    try {
      const q = new OfflineQueue();
      const sale = { client_uuid: "sale-1", total: 10 };
      expect(q.enqueueCheckout(sale).ok).toBe(true);
      expect(q.enqueueCheckout(sale).ok).toBe(true);
      expect(q.getPending().length).toBe(1);
      const calls = [];
      q.setBatchProcessor(async (entries) => {
        calls.push(entries.map((e) => e.client_uuid));
        return entries.map((e) => ({ client_uuid: e.client_uuid, ok: true }));
      });
      const first = await q.sync();
      expect(first.synced).toBe(1);
      expect(calls).toEqual([["sale-1"]]);
      const second = await q.sync();
      expect(second.synced).toBe(0);
      expect(calls.length).toBe(1);
      expect(q.getPending().length).toBe(0);
    } finally {
      global.localStorage = previous;
    }
  });
});

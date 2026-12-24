"use strict";

// Phase 9: generic leak scanner.
//
// Tenant A owns real rows in every table the API can show, with marker names.
// The scanner signs in as B's admin and:
//   1. calls every GET route with A's real ids in the path and looks for A's
//      ids or marker text in the response;
//   2. calls every non-GET route with A's ids, expects a refusal (400, 403 or
//      404) unless the route only acts on B, then checks that A's rows are
//      byte-for-byte the same.
//
// Every route needs an entry in tests/helpers/tenant-leak-samples.js. A missing
// entry fails this test, so a new route cannot hide.
//
// Needs a database (run with the normal test suite).

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app
const { collectRoutes } = require("../scripts/tenant-routes");
const { SAMPLES } = require("./helpers/tenant-leak-samples");
const {
  seedLeakTenants,
  cleanupLeakTenants,
  IDS,
  MARKER_A,
  PHONES,
} = require("./helpers/seed-tenant");

jest.setTimeout(120000);

const auth = (token) => ({ Authorization: `Bearer ${token}` });

function expandRoutes(rows) {
  const out = [];
  for (const route of rows) {
    if (route.mount.includes("${base}")) {
      for (const base of ["/transfers", "/transfer", "/inventory-transfers"]) {
        out.push({ ...route, mount: route.mount.replace("${base}", base) });
      }
    } else {
      out.push(route);
    }
  }
  return out;
}

function resolve(value) {
  if (typeof value === "string" && value.startsWith("$")) {
    const key = value.slice(1);
    if (!(key in IDS.a)) throw new Error(`unknown sample reference: ${value}`);
    return IDS.a[key];
  }
  if (Array.isArray(value)) return value.map(resolve);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = resolve(v);
    return out;
  }
  return value;
}

function buildPath(route, sample) {
  return route.mount.replace(/:([A-Za-z0-9_]+)/g, (_m, name) => {
    const value = resolve(sample.params && sample.params[name]);
    if (!value) throw new Error(`missing sample param ${name} for ${route.method} ${route.mount}`);
    return encodeURIComponent(value);
  });
}

function responseText(res) {
  if (typeof res.text === "string" && res.text.length) return res.text;
  if (Buffer.isBuffer(res.body)) return res.body.toString("utf8");
  if (res.body && typeof res.body === "object") return JSON.stringify(res.body);
  return String(res.body == null ? "" : res.body);
}

function idsSent(route, sample) {
  // The caller already knows the ids it put in the URL or body. Ignore those
  // exact values when scanning the answer; markers and other A ids still count.
  const values = new Set();
  const add = (v) => {
    if (typeof v === "string" && v.startsWith("$")) values.add(resolve(v));
    else if (Array.isArray(v)) v.forEach(add);
    else if (v && typeof v === "object") Object.values(v).forEach(add);
  };
  add(sample.params || {});
  add(sample.body || {});
  return values;
}

function leaksIn(text, allowed) {
  const hits = [];
  if (text.includes(MARKER_A)) hits.push(`marker ${MARKER_A}`);
  for (const [name, id] of Object.entries(IDS.a)) {
    if (!allowed.has(id) && text.includes(id)) hits.push(`A.${name}`);
  }
  return [...new Set(hits)];
}

async function snapshotA() {
  const columns = await pool.query(
    `SELECT table_name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'restaurant_id'
      ORDER BY table_name`
  );
  const out = {};
  for (const row of columns.rows) {
    const table = row.table_name;
    if (table === "schema_migrations") continue;
    const res = await pool.query(
      `SELECT count(*)::text || ':' ||
              coalesce(md5(string_agg(row_to_json(t)::text, '|' ORDER BY row_to_json(t)::text)), '')
         FROM "${table}" t
        WHERE t.restaurant_id = $1`,
      [IDS.a.restaurant]
    );
    out[table] = res.rows[0][0];
  }
  const childFilters = {
    checklist_items: "checklist_id IN (SELECT id FROM checklists WHERE restaurant_id = $1)",
    checklist_run_items: "run_id IN (SELECT id FROM checklist_runs WHERE restaurant_id = $1)",
    inventory_count_items: "count_id IN (SELECT id FROM inventory_counts WHERE restaurant_id = $1)",
    inventory_transfer_items: "transfer_id IN (SELECT id FROM inventory_transfers WHERE restaurant_id = $1)",
    purchase_order_items: "purchase_order_id IN (SELECT id FROM purchase_orders WHERE restaurant_id = $1)",
    mfa_recovery_codes: "staff_id IN (SELECT id FROM staff WHERE restaurant_id = $1)",
  };
  for (const [table, where] of Object.entries(childFilters)) {
    const res = await pool.query(
      `SELECT count(*)::text || ':' ||
              coalesce(md5(string_agg(row_to_json(t)::text, '|' ORDER BY row_to_json(t)::text)), '')
         FROM "${table}" t
        WHERE ${where}`,
      [IDS.a.restaurant]
    );
    out[table] = res.rows[0][0];
  }
  return out;
}

let token;
let routes;
let protectedGet;
let nonGet;

beforeAll(async () => {
  await pool.query("SELECT 1");
  await seedLeakTenants();
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: PHONES.bAdmin, password: "Password@1234" });
  if (login.status !== 200) {
    throw new Error(`tenant B login failed: ${login.status} ${JSON.stringify(login.body)}`);
  }
  token = login.body.access_token;

  const collected = collectRoutes();
  routes = expandRoutes(collected.rows);
  // Public GET routes (public menu and guest order status) serve the tenant
  // named by the caller on purpose, so they are not cross-tenant probes.
  protectedGet = routes.filter((r) => r.method === "GET" && r.auth);
  nonGet = routes
    .filter((r) => r.method !== "GET")
    .sort((a, b) => {
      // Logout revokes this token, so it runs last.
      const al = a.mount === "/api/auth/logout" ? 1 : 0;
      const bl = b.mount === "/api/auth/logout" ? 1 : 0;
      return al - bl;
    });
}, 60000);

afterAll(async () => {
  await cleanupLeakTenants();
  await pool.end();
});

describe("Phase 9: generic tenant leak scanner", () => {
  it("has a sample entry for every route, so a new route cannot hide", () => {
    const missing = routes
      .filter((r) => !SAMPLES[`${r.method} ${r.mount}`])
      .map((r) => `${r.method} ${r.mount}`);
    expect(missing).toEqual([]);
  });

  it("returns no A data and no 5xx for every GET route as tenant B", async () => {
    const failures = [];
    for (const route of protectedGet) {
      const key = `${route.method} ${route.mount}`;
      const sample = SAMPLES[key];
      const path = buildPath(route, sample);
      let res;
      try {
        res = await request(app).get(path).query(resolve(sample.query || {})).set(auth(token));
      } catch (err) {
        failures.push(`${key}: request threw ${err.message}`);
        continue;
      }
      if (res.status >= 500) {
        failures.push(`${key}: status ${res.status}`);
        continue;
      }
      const leaks = leaksIn(responseText(res), idsSent(route, sample));
      if (leaks.length) failures.push(`${key}: leaked ${leaks.join(", ")}`);
    }
    expect(failures).toEqual([]);
  });

  it("refuses every non-GET route aimed at A, and leaves A's rows unchanged", async () => {
    const before = await snapshotA();
    const failures = [];
    for (const route of nonGet) {
      const key = `${route.method} ${route.mount}`;
      const sample = SAMPLES[key];
      const path = buildPath(route, sample);
      let call;
      try {
        call = request(app)[route.method.toLowerCase()](path).query(resolve(sample.query || {}));
        if (route.auth) call = call.set(auth(token));
        const res = await call.send(resolve(sample.body || {}));
        const allowedStatuses =
          sample.self || sample.public || sample.idempotent ? null : [400, 403, 404];
        if (res.status >= 500) {
          // The ZATCA production onboarding calls an external service; a 502
          // from that upstream is not a tenant leak.
          if (!(sample.external && res.status === 502)) {
            failures.push(`${key}: status ${res.status}`);
          }
        } else if (allowedStatuses && !allowedStatuses.includes(res.status)) {
          failures.push(`${key}: expected 400/403/404, got ${res.status}`);
        }
        const leaks = leaksIn(responseText(res), idsSent(route, sample));
        if (leaks.length) failures.push(`${key}: leaked ${leaks.join(", ")}`);
      } catch (err) {
        failures.push(`${key}: request threw ${err.message}`);
      }
    }
    expect(failures).toEqual([]);

    const after = await snapshotA();
    const changed = Object.keys(before).filter((table) => before[table] !== after[table]);
    expect(changed).toEqual([]);
  });
});

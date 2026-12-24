"use strict";

/**
 * Stage F — Phase 17 benchmark: p50/p95 for the five hottest tenant paths.
 *
 *   node scripts/bench-tenant.js
 *
 * Needs a migrated database with seed (DATABASE_URL etc.) and RMAN_APP_PASSWORD.
 * Disables background workers to keep noise low. Prints p50 and p95 in ms for:
 *   1. GET /api/orders          (list orders)
 *   2. POST /api/orders         (create order with one item)
 *   3. POST /api/orders/:id/items (add item)
 *   4. GET /api/menu            (list menu)
 *   5. GET /api/orders (KDS-style status filter)
 *
 * Budget: p95 regression under 10 percent vs the RLS-off run.
 */

const http = require("node:http");

// Disable background workers.
process.env.PRINT_ALERT_WORKER = "false";
process.env.EMAIL_SCHEDULE_WORKER = "false";
process.env.OPS_MAIL_WORKER = "false";
process.env.ERROR_LOG_PRUNE_WORKER = "false";
process.env.ZATCA_RETRY_WORKER = "false";
process.env.MANAGER_ALERT_WORKER = "false";
process.env.RESERVATION_WORKER = "false";
process.env.AGGREGATOR_WORKER = "false";
process.env.EXPIRY_WASTE_WORKER = "false";
process.env.LOG_LEVEL = "error";

const config = require("../src/config");
const app = require("../src/app");
const { closePool } = require("../src/db/pool");

const PORT = 3099;
const HOST = "127.0.0.1";
const CONCURRENCY = 10;
const REQUESTS = Number(process.env.BENCH_REQUESTS || 200);
const WARMUP = Number(process.env.BENCH_WARMUP || 10);
const MENU_ITEM_ID = "c0000000-0000-0000-0000-000000000001";

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  return { p50: at(0.5), p95: at(0.95), n: sorted.length };
}

function request(method, path, token, body) {
  return new Promise((resolve) => {
    const payload = body ? JSON.stringify(body) : null;
    const opts = {
      host: HOST,
      port: PORT,
      path,
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(payload ? { "Content-Length": Buffer.byteLength(payload) } : {}),
      },
    };
    const started = process.hrtime.bigint();
    const req = http.request(opts, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => {
        const ms = Number(process.hrtime.bigint() - started) / 1e6;
        resolve(ms);
      });
    });
    req.on("error", () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      resolve(ms);
    });
    if (payload) req.write(payload);
    req.end();
  });
}

async function runScenario(name, fn) {
  // warmup
  for (let i = 0; i < WARMUP; i++) await fn();
  const samples = [];
  // concurrency-limited
  let inFlight = 0;
  let launched = 0;
  let done = 0;
  await new Promise((resolve) => {
    const launch = () => {
      while (inFlight < CONCURRENCY && launched < REQUESTS) {
        inFlight++;
        launched++;
        fn().then((ms) => {
          samples.push(ms);
          inFlight--;
          done++;
          if (done === REQUESTS) resolve();
          else launch();
        });
      }
    };
    launch();
  });
  const s = stats(samples);
  console.log(`${name}: n=${s.n} p50=${s.p50.toFixed(2)}ms p95=${s.p95.toFixed(2)}ms`);
  return s;
}

async function main() {
  const server = app.listen(PORT, HOST);
  await new Promise((resolve) => server.on("listening", resolve));

  // login
  const loginRes = await new Promise((resolve) => {
    const body = JSON.stringify({ phone: "0501111111", password: "Admin@1234" });
    const req = http.request(
      { host: HOST, port: PORT, path: "/api/auth/login", method: "POST", headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } },
      (res) => {
        let d = "";
        res.on("data", (c) => (d += c));
        res.on("end", () => resolve(JSON.parse(d)));
      }
    );
    req.write(body);
    req.end();
  });
  const token = loginRes.access_token;
  if (!token) {
    console.error("login failed", loginRes);
    process.exit(1);
  }

  // pre-create an order for "add items"
  const createRes = await new Promise((resolve) => {
    const body = JSON.stringify({ order_type: "takeaway", items: [{ menu_item_id: MENU_ITEM_ID, quantity: 1, unit_price: 10 }] });
    const req = http.request(
      { host: HOST, port: PORT, path: "/api/orders", method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } },
      (res) => {
        let d = "";
        res.on("data", (c) => (d += c));
        res.on("end", () => resolve(JSON.parse(d)));
      }
    );
    req.write(body);
    req.end();
  });
  const orderId = createRes.order && createRes.order.id;

  const results = {};
  results.listOrders = await runScenario("listOrders", () =>
    request("GET", "/api/orders", token)
  );
  results.createOrder = await runScenario("createOrder", () =>
    request("POST", "/api/orders", token, { order_type: "takeaway", items: [{ menu_item_id: MENU_ITEM_ID, quantity: 1, unit_price: 10 }] })
  );
  results.addItems = await runScenario("addItems", () =>
    request("POST", `/api/orders/${orderId}/items`, token, { items: [{ menu_item_id: MENU_ITEM_ID, quantity: 1, unit_price: 10 }] })
  );
  results.listMenu = await runScenario("listMenu", () =>
    request("GET", "/api/menu", token)
  );
  results.kdsList = await runScenario("kdsList", () =>
    request("GET", "/api/orders?status=confirmed", token)
  );

  console.log("\nSUMMARY_JSON=" + JSON.stringify(results));
  server.close();
  await closePool();
}

main().catch((err) => {
  console.error("bench failed:", err);
  process.exit(1);
});

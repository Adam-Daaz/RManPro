"use strict";

const http = require("node:http");
const WebSocket = require("ws");

const MODE = process.env.MODE || "http";
const BASE = process.env.BASE_URL || "http://127.0.0.1:3000";
const AUTH_TOKEN = process.env.AUTH_TOKEN || "";

function authHeaders(extra = {}) {
  return AUTH_TOKEN ? { ...extra, Authorization: `Bearer ${AUTH_TOKEN}` } : extra;
}

/* ---------- HTTP helpers (used by WS mode to set up a trigger) ---------- */
function httpRequest(method, path, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE);
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        headers: authHeaders(
          body ? { "Content-Type": "application/json" } : {}
        ),
      },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          let parsed = data;
          try {
            parsed = data ? JSON.parse(data) : null;
          } catch (e) {
            /* keep raw */
          }
          resolve({ status: res.statusCode, body: parsed });
        });
      }
    );
    req.on("error", reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

/* ---------- HTTP mode ---------- */
async function runHttp() {
  const PATH = process.env.PATH_TO_TEST || "/health";
  const CONCURRENCY = Number(process.env.CONCURRENCY || 50);
  const REQUESTS = Number(process.env.REQUESTS || 500);

  function requestOnce() {
    return new Promise((resolve) => {
      const start = process.hrtime.bigint();
      const url = new URL(PATH, BASE);
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname + url.search,
          method: "GET",
          headers: authHeaders(),
        },
        (res) => {
          res.resume();
          res.on("end", () => {
            const ms = Number(process.hrtime.bigint() - start) / 1e6;
            resolve({ status: res.statusCode, ms });
          });
        }
      );
      req.on("error", (e) => {
        const ms = Number(process.hrtime.bigint() - start) / 1e6;
        resolve({ status: 0, ms, error: e.message });
      });
      req.end();
    });
  }

  const results = [];
  let inFlight = 0;
  let sent = 0;
  await new Promise((resolve) => {
    const tick = () => {
      while (inFlight < CONCURRENCY && sent < REQUESTS) {
        inFlight++;
        sent++;
        requestOnce().then((r) => {
          results.push(r);
          inFlight--;
          if (results.length === REQUESTS) resolve();
          else tick();
        });
      }
      if (sent >= REQUESTS && inFlight === 0 && results.length === REQUESTS) resolve();
    };
    tick();
  });

  const latencies = results.map((r) => r.ms).sort((a, b) => a - b);
  const p = (q) => latencies[Math.floor((latencies.length - 1) * q)];
  const errors = results.filter((r) => r.status < 200 || r.status >= 400).length;
  console.log(JSON.stringify({
    mode: "http",
    base: BASE,
    path: PATH,
    requests: REQUESTS,
    concurrency: CONCURRENCY,
    authenticated: Boolean(AUTH_TOKEN),
    statusCounts: results.reduce((acc, r) => { acc[r.status] = (acc[r.status] || 0) + 1; return acc; }, {}),
    errors,
    p50_ms: Number(p(0.5)).toFixed(1),
    p95_ms: Number(p(0.95)).toFixed(1),
    p99_ms: Number(p(0.99)).toFixed(1),
    max_ms: Number(Math.max(...latencies)).toFixed(1),
  }, null, 2));
}

/* ---------- WebSocket fan-out + message delivery mode ---------- */
async function runWs() {
  const WS_PATH = process.env.WS_PATH || "/ws";
  const CONNECTIONS = Number(process.env.CONNECTIONS || 50);
  const DELIVERY_WINDOW_MS = Number(process.env.DELIVERY_WINDOW_MS || process.env.DURATION_MS || 2000);
  const TRIGGER_STATUS = process.env.TRIGGER_STATUS || "confirmed";
  const wsUrl = BASE.replace(/^http/, "ws") + WS_PATH;
  const protocols = AUTH_TOKEN ? ["rman.v1", `bearer.${AUTH_TOKEN}`] : ["rman.v1"];

  // 1. Discover (or accept via env) a table + menu item so we can create an
  //    order whose status change will be broadcast to every connected socket.
  let tableId = process.env.TABLE_ID || null;
  let menuItemId = process.env.MENU_ITEM_ID || null;
  if (!tableId) {
    try {
      const t = await httpRequest("GET", "/api/tables");
      const tables = Array.isArray(t.body) ? t.body : (t.body && t.body.tables) || [];
      tableId = tables.length ? tables[0].id : null;
    } catch (e) {
      console.error("tables fetch failed", e.message);
    }
  }
  if (!menuItemId) {
    try {
      const m = await httpRequest("GET", "/api/menu");
      const cats = Array.isArray(m.body) ? m.body : (m.body && m.body.categories) || [];
      for (const c of cats) {
        if (c.items && c.items.length) { menuItemId = c.items[0].id; break; }
      }
    } catch (e) {
      console.error("menu fetch failed", e.message);
    }
  }

  // 2. Create the order BEFORE opening sockets, so the order:new broadcast
  //    (which fires on creation) is not counted as part of this measurement.
  let orderId = process.env.ORDER_ID || null;
  let createdOrder = false;
  if (!orderId && tableId && menuItemId) {
    try {
      const create = await httpRequest("POST", "/api/orders", {
        table_id: tableId,
        items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 0 }],
      });
      if (create.status >= 200 && create.status < 300 && create.body && create.body.order) {
        orderId = create.body.order.id;
        createdOrder = true;
      } else {
        console.error("order create failed", create.status, create.body);
      }
    } catch (e) {
      console.error("order create error", e.message);
    }
  }

  // 3. Open all connections and wait for them to be ready.
  const sockets = [];
  const socketState = [];
  const openTimes = [];
  let triggerTime = null;
  const receivedLatencies = [];
  let receivedCount = 0;
  let receivedAfterTrigger = 0;

  await Promise.all(Array.from({ length: CONNECTIONS }, () => new Promise((resolve) => {
    const t0 = Date.now();
    const socket = new WebSocket(wsUrl, protocols);
    const state = { received: false };
    sockets.push(socket);
    socketState.push(state);
    socket.on("open", () => {
      openTimes.push(Date.now() - t0);
      resolve();
    });
    socket.on("message", () => {
      receivedCount++;
      // Measure at most one delivered message per socket so a single trigger
      // that fans out multiple broadcast types cannot inflate the count.
      if (triggerTime !== null && !state.received) {
        state.received = true;
        receivedAfterTrigger++;
        receivedLatencies.push(Date.now() - triggerTime);
      }
    });
    socket.on("error", (err) => {
      console.error("ws error", err.message);
      resolve();
    });
    socket.on("close", () => resolve());
    // Safety net so a hung socket cannot stall the run forever.
    setTimeout(() => { try { socket.close(); } catch (e) { /* ignore */ } resolve(); }, DELIVERY_WINDOW_MS + 5000);
  })));

  const connected = openTimes.length;
  const avgConnect = connected ? (openTimes.reduce((a, b) => a + b, 0) / connected).toFixed(1) : "n/a";

  // 4. Trigger the broadcast by moving the order to TRIGGER_STATUS.
  let triggerOk = false;
  let triggerStatus = null;
  if (orderId) {
    triggerTime = Date.now();
    try {
      const res = await httpRequest("PATCH", `/api/orders/${orderId}/status`, { status: TRIGGER_STATUS });
      triggerOk = res.status >= 200 && res.status < 300;
      triggerStatus = res.status;
      if (!triggerOk) console.error("status trigger failed", res.status, res.body);
    } catch (e) {
      console.error("status trigger error", e.message);
      triggerTime = null;
    }
  } else {
    console.error("no order id available; skipping trigger");
  }

  // 5. Wait for the delivery window so late messages can arrive.
  await new Promise((resolve) => setTimeout(resolve, DELIVERY_WINDOW_MS));

  // 6. Close sockets.
  for (const s of sockets) {
    try { s.close(); } catch (e) { /* ignore */ }
  }

  const latencies = receivedLatencies.slice().sort((a, b) => a - b);
  const p = (q) => (latencies.length ? latencies[Math.floor((latencies.length - 1) * q)] : 0);
  const deliveryRate = connected > 0 ? (receivedAfterTrigger / connected).toFixed(3) : "n/a";

  console.log(JSON.stringify({
    mode: "ws",
    base: BASE,
    ws_path: WS_PATH,
    connections_requested: CONNECTIONS,
    connections_opened: connected,
    avg_connect_ms: avgConnect,
    order_id: orderId,
    created_order: createdOrder,
    trigger_status: TRIGGER_STATUS,
    trigger_http_status: triggerStatus,
    trigger_ok: triggerOk,
    delivery_window_ms: DELIVERY_WINDOW_MS,
    messages_received_total: receivedCount,
    messages_received_after_trigger: receivedAfterTrigger,
    delivery_rate: deliveryRate,
    delivery_p50_ms: latencies.length ? Number(p(0.5)).toFixed(1) : "n/a",
    delivery_p95_ms: latencies.length ? Number(p(0.95)).toFixed(1) : "n/a",
    delivery_p99_ms: latencies.length ? Number(p(0.99)).toFixed(1) : "n/a",
    delivery_max_ms: latencies.length ? Number(Math.max(...latencies)).toFixed(1) : "n/a",
  }, null, 2));
}

if (MODE === "ws") runWs().catch((e) => { console.error(e); process.exit(1); });
else runHttp().catch((e) => { console.error(e); process.exit(1); });

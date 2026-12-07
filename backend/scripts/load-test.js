"use strict";

const http = require("node:http");
const WebSocket = require("ws");

const MODE = process.env.MODE || "http";
const BASE = process.env.BASE_URL || "http://127.0.0.1:3000";
const AUTH_TOKEN = process.env.AUTH_TOKEN || "";

function authHeaders(extra = {}) {
  return AUTH_TOKEN ? { ...extra, Authorization: `Bearer ${AUTH_TOKEN}` } : extra;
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

/* ---------- WebSocket fan-out mode ---------- */
async function runWs() {
  const WS_PATH = process.env.WS_PATH || "/ws";
  const CONNECTIONS = Number(process.env.CONNECTIONS || 100);
  const DURATION_MS = Number(process.env.DURATION_MS || 5000);
  const wsUrl = BASE.replace(/^http/, "ws") + WS_PATH;
  const protocols = AUTH_TOKEN ? ["rman.v1", `bearer.${AUTH_TOKEN}`] : ["rman.v1"];

  const opened = [];
  let messages = 0;
  await Promise.all(Array.from({ length: CONNECTIONS }, () => new Promise((resolve) => {
    const t0 = Date.now();
    const socket = new WebSocket(wsUrl, protocols);
    socket.on("open", () => {
      opened.push(Date.now() - t0);
      resolve();
    });
    socket.on("message", () => { messages++; });
    socket.on("error", (err) => { console.error("ws error", err.message); resolve(); });
    socket.on("close", () => resolve());
    setTimeout(() => { try { socket.close(); } catch (e) { /* ignore */ } resolve(); }, DURATION_MS);
  })));

  const connected = opened.length;
  const avgConnect = connected ? (opened.reduce((a, b) => a + b, 0) / connected).toFixed(1) : "n/a";
  console.log(JSON.stringify({
    mode: "ws",
    base: BASE,
    ws_path: WS_PATH,
    connections_requested: CONNECTIONS,
    connections_opened: connected,
    avg_connect_ms: avgConnect,
    messages_received: messages,
    duration_ms: DURATION_MS,
  }, null, 2));
}

if (MODE === "ws") runWs().catch((e) => { console.error(e); process.exit(1); });
else runHttp().catch((e) => { console.error(e); process.exit(1); });
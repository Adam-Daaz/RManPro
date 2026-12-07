"use strict";

const http = require("node:http");

const BASE = process.env.BASE_URL || "http://127.0.0.1:3000";
const PATH = process.env.PATH_TO_TEST || "/health";
const CONCURRENCY = Number(process.env.CONCURRENCY || 50);
const REQUESTS = Number(process.env.REQUESTS || 500);

function requestOnce() {
  return new Promise((resolve) => {
    const start = process.hrtime.bigint();
    const req = http.get(BASE + PATH, (res) => {
      res.resume();
      res.on("end", () => {
        const ms = Number(process.hrtime.bigint() - start) / 1e6;
        resolve({ status: res.statusCode, ms });
      });
    });
    req.on("error", (e) => {
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      resolve({ status: 0, ms, error: e.message });
    });
  });
}

async function run() {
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
      if (sent >= REQUESTS && inFlight === 0) resolve();
    };
    tick();
  });

  const latencies = results.map((r) => r.ms).sort((a, b) => a - b);
  const p = (q) => latencies[Math.floor((latencies.length - 1) * q)];
  const errors = results.filter((r) => r.status !== 200 && r.status !== 503).length;
  console.log(JSON.stringify({
    base: BASE,
    path: PATH,
    requests: REQUESTS,
    concurrency: CONCURRENCY,
    statusCounts: results.reduce((acc, r) => { acc[r.status] = (acc[r.status] || 0) + 1; return acc; }, {}),
    errors,
    p50_ms: p(0.5).toFixed(1),
    p95_ms: p(0.95).toFixed(1),
    p99_ms: p(0.99).toFixed(1),
    max_ms: Math.max(...latencies).toFixed(1),
  }, null, 2));
}

run().catch((e) => { console.error(e); process.exit(1); });
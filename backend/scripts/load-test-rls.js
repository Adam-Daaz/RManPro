"use strict";

async function runLoadTest(options) {
  const {
    baseUrl,
    path = "/api/auth/me",
    token,
    concurrency = 10,
    requests = 100,
  } = options;
  const latencies = [];
  let errors = 0;
  let next = 0;

  async function worker() {
    while (true) {
      const i = next++;
      if (i >= requests) break;
      const start = process.hrtime.bigint();
      try {
        const res = await fetch(`${baseUrl}${path}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) errors += 1;
        latencies.push(Number(process.hrtime.bigint() - start) / 1e6);
      } catch (err) {
        errors += 1;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const sorted = latencies.slice().sort((a, b) => a - b);
  const avg = latencies.length ? latencies.reduce((a, b) => a + b, 0) / latencies.length : 0;
  const p95 = sorted.length ? sorted[Math.floor(sorted.length * 0.95)] : 0;
  return { requests, concurrency, errors, avg_ms: Number(avg.toFixed(2)), p95_ms: Number(p95.toFixed(2)) };
}

if (require.main === module) {
  (async () => {
    const result = await runLoadTest({
      baseUrl: process.env.BASE_URL || "http://127.0.0.1:3000",
      path: process.env.PATH_NAME || "/api/auth/me",
      token: process.env.TOKEN,
      concurrency: Number(process.env.CONCURRENCY || 10),
      requests: Number(process.env.REQUESTS || 100),
    });
    console.log(JSON.stringify(result, null, 2));
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { runLoadTest };
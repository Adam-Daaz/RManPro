"use strict";

/**
 * Manual end-to-end check for the print agent (not part of the jest suite).
 * Drives the real worker process against the local database with the file
 * transport (success path) and a closed TCP port (failure/backoff path), then
 * removes everything it created.
 */

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("../backend/node_modules/pg");

const ROOT = path.resolve(__dirname, "..");
const DATABASE_URL = "postgres://restaurant_user:local_dev_password@localhost:5432/restaurant";
const PRINT_DIR = "/tmp/rman-print-e2e";
const pool = new Pool({ connectionString: DATABASE_URL });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function runAgent(env, durationMs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["print-agent/worker.js"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL, NODE_ENV: "development", ...env },
    });
    let output = "";
    child.stdout.on("data", (d) => (output += d.toString()));
    child.stderr.on("data", (d) => (output += d.toString()));
    const timer = setTimeout(() => child.kill("SIGTERM"), durationMs);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ output, code, signal });
    });
  });
}

async function jobRow(id) {
  const res = await pool.query(
    `SELECT status, attempts, last_error, printed_at, next_attempt_at,
            GREATEST(0, EXTRACT(EPOCH FROM (next_attempt_at - now())))::int AS seconds_until_retry
       FROM print_jobs WHERE id = $1`,
    [id]
  );
  return res.rows[0];
}

async function insertJob(restaurantId, label) {
  const res = await pool.query(
    `INSERT INTO print_jobs (restaurant_id, type, station, payload, status)
     VALUES ($1, 'receipt', 'cashier', $2::jsonb, 'queued')
     RETURNING id`,
    [
      restaurantId,
      JSON.stringify({
        order_number: label,
        grand_total: 10,
        payment_method: "cash",
        items: [{ name: "Tea", qty: 1, unit_price: 10, line_total: 10 }],
      }),
    ]
  );
  return res.rows[0].id;
}

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
  console.log(`  ok - ${message}`);
}

(async () => {
  let restaurantId;
  try {
    const restaurant = await pool.query(
      `INSERT INTO restaurants (name, phone) VALUES ('Print Agent E2E', $1) RETURNING id`,
      ["05" + String(Date.now()).slice(-8)]
    );
    restaurantId = restaurant.rows[0].id;
    fs.rmSync(PRINT_DIR, { recursive: true, force: true });

    console.log("\n=== 1. success path: FILE transport ===");
    const goodJob = await insertJob(restaurantId, "E2E-FILE");
    const fileRun = await runAgent(
      { RESTAURANT_ID: restaurantId, PRINT_TRANSPORT: "file", PRINT_DIR },
      8000
    );
    console.log(fileRun.output.trim());
    const printed = await jobRow(goodJob);
    console.log("  row:", printed);
    assert(printed.status === "printed", "job reached printed");
    assert(printed.attempts === 1, "exactly one attempt");
    assert(printed.printed_at !== null, "printed_at recorded");
    assert(printed.next_attempt_at === null, "no retry scheduled after success");
    const files = fs.readdirSync(PRINT_DIR).filter((f) => f.startsWith(goodJob));
    assert(files.length === 1, `one ESC/POS file written (${files.join(",")})`);
    const bytes = fs.readFileSync(path.join(PRINT_DIR, files[0]));
    assert(bytes.length > 0, `file is not empty (${bytes.length} bytes)`);

    console.log("\n=== 2. failure path: TCP transport to a closed port ===");
    const badJob = await insertJob(restaurantId, "E2E-RETRY");
    const tcpEnv = {
      RESTAURANT_ID: restaurantId,
      PRINT_TRANSPORT: "tcp",
      PRINT_STATIONS: "cashier=127.0.0.1:9",
      PRINT_TIMEOUT_MS: "1000",
    };

    // First poll fails immediately, then the agent must wait out the 10s backoff.
    const firstWindow = runAgent(tcpEnv, 6000);
    const firstRun = await firstWindow;
    console.log(firstRun.output.trim());
    const afterFirst = await jobRow(badJob);
    console.log("  after first poll:", afterFirst);
    assert(afterFirst.status === "failed", "job marked failed");
    assert(afterFirst.attempts === 1, "one attempt so far");
    assert(
      typeof afterFirst.last_error === "string" && afterFirst.last_error.includes("ECONNREFUSED"),
      `last_error records the printer error (${afterFirst.last_error})`
    );
    assert(afterFirst.seconds_until_retry > 0, `next attempt is scheduled (${afterFirst.seconds_until_retry}s)`);

    // Run again long enough for the 10s backoff to elapse: exactly one more try.
    const secondRun = await runAgent(tcpEnv, 12000);
    console.log(secondRun.output.trim());
    const afterSecond = await jobRow(badJob);
    console.log("  after backoff elapsed:", afterSecond);
    assert(afterSecond.attempts === 2, "second attempt only after the backoff");
    assert(
      afterSecond.seconds_until_retry > 20,
      `second failure backs off longer (${afterSecond.seconds_until_retry}s, expected ~30s)`
    );

    // A manual retry must make the job due now, and file transport then prints it.
    const retryRes = await pool.query(
      "UPDATE print_jobs SET next_attempt_at = now() WHERE id = $1 RETURNING id",
      [badJob]
    );
    assert(retryRes.rowCount === 1, "job made due immediately");
    const recoverRun = await runAgent(
      { RESTAURANT_ID: restaurantId, PRINT_TRANSPORT: "file", PRINT_DIR },
      6000
    );
    console.log(recoverRun.output.trim());
    const recovered = await jobRow(badJob);
    console.log("  after printer recovered:", recovered);
    assert(recovered.status === "printed", "failed job printed once the printer worked");
    assert(recovered.attempts === 3, "attempt counter kept its history");

    console.log("\nALL E2E CHECKS PASSED");
  } finally {
    if (restaurantId) {
      await pool.query("DELETE FROM restaurants WHERE id = $1", [restaurantId]);
    }
    fs.rmSync(PRINT_DIR, { recursive: true, force: true });
    await pool.end();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

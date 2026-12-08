#!/usr/bin/env node
/**
 * RMan Print Agent — Local worker for handling print jobs.
 *
 * Runs as a separate process: `node print-agent/worker.js`
 * Polls the print_jobs table for due queued/failed jobs and prints them.
 *
 * Features:
 * - Polls every 3 seconds for due jobs (no artificial delay)
 * - Renders real ESC/POS (see escpos.js) instead of random success
 * - Sends through a transport (see transport.js): console | file | tcp
 * - Claims a job atomically, so two agents never print the same ticket
 * - Marks a job `printed` only after the transport accepted the bytes
 * - Retries failures with a backoff (10s/30s/60s/120s) up to 5 attempts, so a
 *   printer outage heals itself instead of stranding the ticket in seconds
 * - Recovers jobs stuck in `printing` if an agent died mid-job
 * - Graceful shutdown on SIGTERM
 *
 * The polling/claim logic lives in worker-core.js so tests can drive it.
 */

const { Pool } = require("pg");
const { createTransport } = require("./transport");
const { pollPrintJobs } = require("./worker-core");

// The agent ships as its own package, so it must not require the API's config
// (which also demands JWT_SECRET, a value printing does not need). Fail closed
// on its own: without DATABASE_URL there is nothing to poll.
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("Print agent fatal error: DATABASE_URL is required");
  process.exit(1);
}

const pool = new Pool({ connectionString: databaseUrl });

const POLL_INTERVAL = 3000; // ms

const transport = createTransport();
// One agent normally serves one restaurant; optional so shared agents still work.
const restaurantId = process.env.RESTAURANT_ID || null;
let running = true;

async function poll() {
  try {
    const results = await pollPrintJobs({ pool, transport, restaurantId });
    for (const result of results) {
      const { job } = result;
      if (result.ok) {
        console.log(
          `PRINTED job ${job.id} (type: ${job.type}, station: ${job.station}, transport: ${result.transport})`
        );
      } else {
        console.log(
          `FAILED job ${job.id} (type: ${job.type}, station: ${job.station}): ${result.error}; ` +
            `retrying in ${result.retryInSeconds}s`
        );
      }
    }
  } catch (err) {
    console.error("Poll error:", err.message);
  }
}

async function start() {
  console.log(
    `Print agent started (transport: ${transport.mode}, polling every ${POLL_INTERVAL}ms)`
  );

  await poll();

  const intervalId = setInterval(() => {
    if (!running) {
      clearInterval(intervalId);
      return;
    }
    poll();
  }, POLL_INTERVAL);

  const stop = async () => {
    if (!running) return;
    running = false;
    clearInterval(intervalId);
    await pool.end().catch(() => {});
    process.exit(0);
  };

  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

start().catch((err) => {
  console.error("Print agent fatal error:", err);
  process.exit(1);
});

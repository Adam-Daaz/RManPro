#!/usr/bin/env node
/**
 * RMan Print Agent — Local worker for handling print jobs.
 * 
 * Runs as a separate process: `node print-agent/worker.js`
 * Polls the print_jobs table for queued/failed jobs and attempts printing.
 * 
 * Features:
 * - Polls every 3 seconds for new queued jobs
 * - Marks jobs as printing, then printed or failed
 * - Supports retry on failure (up to 5 attempts)
 * - Emits status via stdio for supervisor monitoring
 * - Graceful shutdown on SIGTERM
 */

const { Pool } = require("pg");
const config = {
  connectionString: process.env.DATABASE_URL,
};
const pool = new Pool(config);

const POLL_INTERVAL = 3000; // ms
const MAX_RETRIES = 5;

let running = true;

async function pollPrintJobs() {
  try {
    const client = await pool.connect();
    try {
      // Get queued jobs older than 5 seconds (to avoid race conditions)
      const { rows: queued } = await client.query(
        `SELECT id, type, station, order_id, payload FROM print_jobs 
         WHERE status = 'queued' AND created_at < now() - interval '5 seconds'
         ORDER BY created_at ASC LIMIT 5`
      );

      // Get failed jobs under max retries
      const { rows: failed } = await client.query(
        `SELECT id, type, station, order_id, payload, attempts FROM print_jobs 
         WHERE status = 'failed' AND attempts < $1
         ORDER BY created_at ASC LIMIT 5`,
        [MAX_RETRIES]
      );

      const jobs = [...queued, ...failed];

      for (const job of jobs) {
        if (!running) break;

        try {
          await client.query("BEGIN");

          // Mark as printing
          await client.query(
            `UPDATE print_jobs SET status = 'printing', updated_at = now() WHERE id = $1`,
            [job.id]
          );

          // Simulate printing (in production, send to actual printer here)
          // For now, succeed after 1 attempt, fail on subsequent for demo
          const succeed = job.attempts < 1 || Math.random() > 0.3;

          if (succeed) {
            await client.query(
              `UPDATE print_jobs SET status = 'printed', printed_at = now(), attempts = attempts + 1, updated_at = now() WHERE id = $1`,
              [job.id]
            );
            console.log(`PRINTED job ${job.id} (type: ${job.type}, station: ${job.station})`);
          } else {
            await client.query(
              `UPDATE print_jobs SET status = 'failed', last_error = 'simulated_print_failure', attempts = attempts + 1, updated_at = now() WHERE id = $1`,
              [job.id]
            );
            console.log(`FAILED job ${job.id} (type: ${job.type}, station: ${job.station}), attempt ${job.attempts + 1}`);
          }

          await client.query("COMMIT");
        } catch (err) {
          await client.query("ROLLBACK");
          console.error(`Error processing job ${job.id}:`, err.message);
        }
      }
    } finally {
      client.release();
    }
  } catch (err) {
    console.error("Poll error:", err.message);
  }
}

async function start() {
  console.log("Print agent started, polling every ${POLL_INTERVAL}ms");
  
  // Initial poll
  await pollPrintJobs();
  
  // Set up interval
  const intervalId = setInterval(() => {
    if (!running) {
      clearInterval(intervalId);
      return;
    }
    pollPrintJobs();
  }, POLL_INTERVAL);

  // Handle graceful shutdown
  process.on("SIGTERM", async () => {
    console.log("Print agent shutting down...");
    running = false;
    clearInterval(intervalId);
    await pool.end();
    process.exit(0);
  });
}

start().catch((err) => {
  console.Fatal("Print agent fatal error:", err);
  process.exit(1);
});
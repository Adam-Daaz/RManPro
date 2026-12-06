#!/usr/bin/env node
/**
 * RMan Print Agent — Local worker for handling print jobs.
 *
 * Runs as a separate process: `node print-agent/worker.js`
 * Polls the print_jobs table for queued/failed jobs and sends them to a printer.
 *
 * Features:
 * - Polls every 3 seconds for new queued jobs (no artificial delay)
 * - Renders real ESC/POS (see escpos.js) instead of random success
 * - Sends through a transport (see transport.js): console | file | tcp
 * - Claims a job atomically, so two agents never print the same ticket
 * - Marks a job `printed` only after the transport accepted the bytes
 * - Retries failures up to 5 attempts, recording the last error
 * - Recovers jobs stuck in `printing` if an agent died mid-job
 * - Graceful shutdown on SIGTERM
 */

const { Pool } = require("pg");
const { buildEscPos, renderText } = require("./escpos");
const { createTransport } = require("./transport");

if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = "postgres://restaurant_user:local_dev_password@postgres:5432/restaurant";
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

const POLL_INTERVAL = 3000; // ms
const MAX_RETRIES = 5;
// Longer than any transport timeout, so only a dead agent is recovered.
const STUCK_PRINTING_MINUTES = 2;

const transport = createTransport();
let running = true;

async function processJob(job) {
  const text = renderText(job);
  const buffer = buildEscPos(job);
  return transport.print(job, buffer, text);
}

async function pollPrintJobs() {
  try {
    const client = await pool.connect();
    try {
      // A crash between 'printing' and the final update would hide a job
      // forever. Nothing is deleted: the ticket is queued again and retried.
      await client.query(
        `UPDATE print_jobs
            SET status = 'queued', last_error = 'recovered_from_stuck_printing', updated_at = now()
          WHERE status = 'printing'
            AND updated_at < now() - ($1::text || ' minutes')::interval`,
        [STUCK_PRINTING_MINUTES]
      );

      const { rows: queued } = await client.query(
        `SELECT id, type, station, order_id, payload FROM print_jobs
         WHERE status = 'queued'
         ORDER BY created_at ASC LIMIT 5`
      );

      const { rows: failed } = await client.query(
        `SELECT id, type, station, order_id, payload, attempts FROM print_jobs
         WHERE status = 'failed' AND attempts < $1
         ORDER BY created_at ASC LIMIT 5`,
        [MAX_RETRIES]
      );

      for (const job of [...queued, ...failed]) {
        if (!running) break;

        // Claim first: a second agent that selected the same row gets 0 rows
        // and skips it, so one ticket is never printed twice.
        const claim = await client.query(
          `UPDATE print_jobs
              SET status = 'printing', attempts = attempts + 1, updated_at = now()
            WHERE id = $1 AND status IN ('queued', 'failed')
            RETURNING id`,
          [job.id]
        );
        if (claim.rowCount === 0) continue;

        try {
          const result = await processJob(job);
          await client.query(
            `UPDATE print_jobs
                SET status = 'printed', printed_at = now(), last_error = NULL, updated_at = now()
              WHERE id = $1`,
            [job.id]
          );
          console.log(
            `PRINTED job ${job.id} (type: ${job.type}, station: ${job.station}, transport: ${result.transport})`
          );
        } catch (err) {
          // The ticket never reached the printer: keep it retryable and say why.
          await client.query(
            `UPDATE print_jobs
                SET status = 'failed', last_error = $2, updated_at = now()
              WHERE id = $1`,
            [job.id, String(err.message || err).slice(0, 500)]
          );
          console.log(
            `FAILED job ${job.id} (type: ${job.type}, station: ${job.station}): ${err.message}`
          );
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
  console.log(
    `Print agent started (transport: ${transport.mode}), polling every ${POLL_INTERVAL}ms`
  );

  await pollPrintJobs();

  const intervalId = setInterval(() => {
    if (!running) {
      clearInterval(intervalId);
      return;
    }
    pollPrintJobs();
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

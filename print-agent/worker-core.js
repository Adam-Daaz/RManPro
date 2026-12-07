"use strict";

/**
 * Polling core for the print agent, split out of worker.js so it can be driven
 * by tests without an interval, a process or a real printer.
 *
 * One poll does three things:
 *   1. Recovers jobs stuck in `printing` (the agent died mid-ticket).
 *   2. Claims due `queued` / retryable `failed` jobs atomically, so two agents
 *      never print the same ticket.
 *   3. Marks `printed` only after the transport accepted the bytes; otherwise
 *      `failed` with the reason and a backoff before the next automatic try.
 *
 * Backoff exists because a 3-second retry loop burned all five attempts in
 * ~15 seconds: a printer that was rebooting looked permanently broken and the
 * ticket had to be requeued by hand. With the schedule below the same outage
 * (about four minutes) heals itself.
 */

const { buildEscPos, renderText } = require("./escpos");

const MAX_RETRIES = 5;
// Longer than any transport timeout, so only a dead agent is recovered.
const STUCK_PRINTING_MINUTES = 2;
// Seconds to wait after the attempt that just failed, indexed by attempt
// number (1..5). Anything beyond the table uses the last entry.
const RETRY_BACKOFF_SECONDS = [0, 10, 30, 60, 120];

function retryDelaySeconds(attempts) {
  const index = Math.min(Math.max(Number(attempts) || 0, 0), RETRY_BACKOFF_SECONDS.length - 1);
  return RETRY_BACKOFF_SECONDS[index];
}

/**
 * @param {object} options
 * @param {{connect: Function}} options.pool
 * @param {{print: Function}} options.transport
 * @param {number} [options.maxRetries] stop retrying after this many attempts
 * @param {number} [options.batchSize] jobs per status per poll
 * @param {string|null} [options.restaurantId] restrict to one restaurant
 * @returns {Promise<Array<{job: object, ok: boolean, attempt: number, transport?: string, error?: string, retryInSeconds?: number}>>}
 */
async function pollPrintJobs({
  pool,
  transport,
  maxRetries = MAX_RETRIES,
  batchSize = 5,
  restaurantId = null,
} = {}) {
  if (!pool) throw new Error("pollPrintJobs requires a pool");
  if (!transport || typeof transport.print !== "function") {
    throw new Error("pollPrintJobs requires a transport with print()");
  }

  const results = [];
  const client = await pool.connect();
  try {
    // A crash between 'printing' and the final update would hide a job forever.
    // Nothing is deleted: the ticket is queued again and retried.
    await client.query(
      `UPDATE print_jobs
          SET status = 'queued', last_error = 'recovered_from_stuck_printing',
              next_attempt_at = now(), updated_at = now()
        WHERE status = 'printing'
          AND updated_at < now() - ($1::text || ' minutes')::interval`,
      [STUCK_PRINTING_MINUTES]
    );

    const { rows: queued } = await client.query(
      `SELECT id, type, station, order_id, payload, attempts FROM print_jobs
        WHERE status = 'queued'
          AND (next_attempt_at IS NULL OR next_attempt_at <= now())
          AND ($2::uuid IS NULL OR restaurant_id = $2::uuid)
        ORDER BY created_at ASC LIMIT $1`,
      [batchSize, restaurantId]
    );

    const { rows: failed } = await client.query(
      `SELECT id, type, station, order_id, payload, attempts FROM print_jobs
        WHERE status = 'failed' AND attempts < $1
          AND (next_attempt_at IS NULL OR next_attempt_at <= now())
          AND ($3::uuid IS NULL OR restaurant_id = $3::uuid)
        ORDER BY created_at ASC LIMIT $2`,
      [maxRetries, batchSize, restaurantId]
    );

    for (const job of [...queued, ...failed]) {
      // Claim first: a second agent that selected the same row gets 0 rows and
      // skips it. A job whose backoff has not elapsed is not claimed either.
      const claim = await client.query(
        `UPDATE print_jobs
            SET status = 'printing', attempts = attempts + 1, updated_at = now()
          WHERE id = $1 AND status IN ('queued', 'failed')
            AND (next_attempt_at IS NULL OR next_attempt_at <= now())
          RETURNING attempts`,
        [job.id]
      );
      if (claim.rowCount === 0) continue;
      const attempt = claim.rows[0].attempts;

      try {
        const outcome = await transport.print(job, buildEscPos(job), renderText(job));
        await client.query(
          `UPDATE print_jobs
              SET status = 'printed', printed_at = now(), last_error = NULL,
                  next_attempt_at = NULL, updated_at = now()
            WHERE id = $1`,
          [job.id]
        );
        results.push({ job, ok: true, attempt, transport: outcome && outcome.transport });
      } catch (err) {
        // The ticket never reached the printer: keep it retryable, say why and
        // come back later instead of hammering a dead printer.
        const message = String(err.message || err).slice(0, 500);
        const retryInSeconds = retryDelaySeconds(attempt);
        await client.query(
          `UPDATE print_jobs
              SET status = 'failed', last_error = $2,
                  next_attempt_at = now() + ($3::text || ' seconds')::interval,
                  updated_at = now()
            WHERE id = $1`,
          [job.id, message, retryInSeconds]
        );
        results.push({ job, ok: false, attempt, error: message, retryInSeconds });
      }
    }
  } finally {
    client.release();
  }
  return results;
}

module.exports = {
  pollPrintJobs,
  retryDelaySeconds,
  MAX_RETRIES,
  STUCK_PRINTING_MINUTES,
  RETRY_BACKOFF_SECONDS,
};

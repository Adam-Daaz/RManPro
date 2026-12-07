"use strict";

const { pool } = require("../db/pool");

// Matches print-agent's MAX_RETRIES: past this many attempts nothing will retry
// the job automatically, so only then is it a failure a human must handle.
const PRINT_MAX_ATTEMPTS = 5;

/**
 * Printer queue health for one restaurant, shared by GET /api/print/health and
 * the monitoring overview so both screens agree on the numbers.
 *
 * `failed` counts jobs that need a human: exhausted retries, or a failure that
 * no longer has a scheduled retry. `waiting_retry` is the backoff window and is
 * not an alarm on its own.
 */
async function getPrintHealth(restaurantId) {
  const result = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'failed'
         AND (attempts >= $2 OR next_attempt_at IS NULL OR next_attempt_at <= now()))::int AS failed,
       COUNT(*) FILTER (WHERE status = 'failed' AND attempts < $2
         AND next_attempt_at > now())::int AS waiting_retry,
       COUNT(*) FILTER (WHERE status = 'queued')::int AS queued,
       COUNT(*) FILTER (WHERE status = 'printing')::int AS printing,
       COALESCE(
         EXTRACT(EPOCH FROM (now() - MIN(created_at)
           FILTER (WHERE status = 'queued' AND created_at > now() - interval '24 hours'))),
         0
       )::int AS oldest_queued_age_s
     FROM print_jobs
     WHERE restaurant_id = $1`,
    [restaurantId, PRINT_MAX_ATTEMPTS]
  );
  const row = result.rows[0];
  // Two minutes is longer than any transport timeout plus one poll cycle.
  const staleQueue = row.oldest_queued_age_s > 120;
  return {
    failed: row.failed,
    waiting_retry: row.waiting_retry,
    queued: row.queued,
    printing: row.printing,
    oldest_queued_age_s: row.oldest_queued_age_s,
    needs_attention: row.failed > 0 || staleQueue,
  };
}

module.exports = { getPrintHealth, PRINT_MAX_ATTEMPTS };

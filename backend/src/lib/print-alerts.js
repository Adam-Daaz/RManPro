"use strict";

// Scheduler path: claim failed print jobs across tenants for one socket event.
const { systemPool } = require("../db/system-pool");
const { broadcastToRoom } = require("../ws/server");
const { PRINT_MAX_ATTEMPTS } = require("./print-health");

/**
 * Announce print jobs that will never be retried on their own.
 *
 * The print agent updates print_jobs directly, so it cannot publish a socket
 * event; this scan is what turns an exhausted retry budget into a
 * `print:job_failed` event on the manager's and KDS screens.
 *
 * `alerted_at IS NULL` is claimed in the same UPDATE that selects the rows, so
 * concurrent polls (or a restart mid-cycle) cannot announce a job twice. A job
 * still inside its backoff is not a failure yet and is left for a later poll.
 *
 * @returns {Promise<Array<object>>} the jobs announced by this call
 */
async function notifyFailedPrintJobs() {
  const result = await systemPool.query(
    `UPDATE print_jobs
        SET alerted_at = now()
      WHERE status = 'failed'
        AND alerted_at IS NULL
        AND (attempts >= $1 OR next_attempt_at IS NULL)
      RETURNING id, restaurant_id, type, station, order_id, attempts, last_error`,
    [PRINT_MAX_ATTEMPTS]
  );

  for (const job of result.rows) {
    broadcastToRoom(`restaurant:${job.restaurant_id}`, {
      type: "print:job_failed",
      job: {
        id: job.id,
        job_type: job.type,
        station: job.station,
        order_id: job.order_id,
        attempts: job.attempts,
        last_error: job.last_error,
      },
    });
  }
  return result.rows;
}

module.exports = { notifyFailedPrintJobs };

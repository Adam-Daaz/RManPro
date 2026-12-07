"use strict";

const { pool } = require("../db/pool");

const VALID_TYPES = ["kitchen_ticket", "receipt", "credit_note", "shift_report"];
const VALID_STATIONS = ["kitchen", "bar", "cashier"];
const VALID_STATUSES = ["queued", "printing", "printed", "failed", "cancelled"];
// Matches print-agent's MAX_RETRIES: past this many attempts nothing will retry
// the job automatically, so only then is it a failure a human must handle.
const PRINT_MAX_ATTEMPTS = 5;

async function createPrintJob(req, res) {
  const { type, station, order_id, payload } = req.body;

  if (!type || !station) {
    return res.status(400).json({
      error: { code: "validation_error", message: "type and station are required" },
    });
  }
  if (!VALID_TYPES.includes(type)) {
    return res.status(400).json({
      error: { code: "validation_error", message: `invalid type, must be one of: ${VALID_TYPES.join(", ")}` },
    });
  }
  if (!VALID_STATIONS.includes(station)) {
    return res.status(400).json({
      error: { code: "validation_error", message: `invalid station, must be one of: ${VALID_STATIONS.join(", ")}` },
    });
  }

  const restaurantId = req.restaurant_id;
  if (!restaurantId) {
    return res.status(400).json({ error: { code: "validation_error", message: "restaurant context required" } });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    if (order_id) {
      const orderResult = await client.query(
        "SELECT restaurant_id FROM orders WHERE id = $1",
        [order_id]
      );
      if (orderResult.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
      }
      if (orderResult.rows[0].restaurant_id !== restaurantId) {
        await client.query("ROLLBACK");
        return res.status(403).json({ error: { code: "forbidden", message: "order does not belong to this restaurant" } });
      }
    }

    const result = await client.query(
      `INSERT INTO print_jobs (restaurant_id, type, station, order_id, payload, status)
       VALUES ($1, $2, $3, $4, $5::jsonb, 'queued')
       RETURNING id, type, station, order_id, status, created_at, attempts, reprint_count`,
      [restaurantId, type, station, order_id || null, JSON.stringify(payload || {})]
    );

    await client.query("COMMIT");
    res.status(201).json({ print_job: result.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  } finally {
    client.release();
  }
}

async function listPrintJobs(req, res) {
  const { status, type, station, from } = req.query;
  const conditions = [];
  const params = [req.restaurant_id];

  conditions.push(`restaurant_id = $1`);
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }
  if (type) {
    params.push(type);
    conditions.push(`type = $${params.length}`);
  }
  if (station) {
    params.push(station);
    conditions.push(`station = $${params.length}`);
  }
  if (from) {
    params.push(from);
    conditions.push(`created_at >= to_timestamp($${params.length})`);
  }

  let query = `SELECT id, type, station, order_id, status, attempts, last_error, created_at, printed_at, reprint_count, reprint_reason FROM print_jobs`;
  if (conditions.length) query += " WHERE " + conditions.join(" AND ");
  query += " ORDER BY created_at DESC LIMIT 50";

  const result = await pool.query(query, params);
  res.json({ print_jobs: result.rows });
}

/**
 * GET /api/print/health — is the printer actually keeping up?
 * A job that failed for good, or a queue nobody is draining, must be visible
 * on the screens instead of dying in the database.
 */
async function printHealth(req, res) {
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
    [req.restaurant_id, PRINT_MAX_ATTEMPTS]
  );

  const row = result.rows[0];
  const staleQueue = row.oldest_queued_age_s > 120;
  res.json({
    ...row,
    // Two minutes is longer than any transport timeout plus one poll cycle.
    needs_attention: row.failed > 0 || staleQueue,
    checked_at: new Date().toISOString(),
  });
}

async function getPrintJob(req, res) {
  const { id } = req.params;
  const params = [id, req.restaurant_id];
  const query = `SELECT id, type, station, order_id, status, attempts, last_error, created_at, printed_at, reprint_count, reprint_reason, payload FROM print_jobs WHERE id = $1 AND restaurant_id = $2`;

  const result = await pool.query(query, params);
  if (result.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "print job not found" } });
  }
  res.json({ print_job: result.rows[0] });
}

async function updatePrintJob(req, res) {
  const { id } = req.params;
  const { status, last_error, reprint_reason } = req.body;

  if (status && !VALID_STATUSES.includes(status)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid status" } });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const jobResult = await client.query(
      "SELECT id, status, attempts, reprint_count FROM print_jobs WHERE id = $1 AND restaurant_id = $2",
      [id, req.restaurant_id]
    );
    if (jobResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "print job not found" } });
    }
    const job = jobResult.rows[0];

    if (status === "printed" && job.status !== "printing") {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: { code: "invalid_state", message: "cannot mark printed without starting print" } });
    }
    if (status === "cancelled" && job.status === "printed") {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: { code: "invalid_state", message: "cannot cancel a printed job" } });
    }

    // A Map, not parallel arrays: a request may legitimately carry both
    // `status` and `reprint_reason`, and two assignments to the same column in
    // one UPDATE is a PostgreSQL error rather than "last one wins".
    const values = new Map();
    if (status) values.set("status", status);
    if (last_error !== undefined) {
      values.set("last_error", last_error);
      values.set("attempts", job.attempts + 1);
    }
    if (reprint_reason) {
      values.set("reprint_reason", reprint_reason);
      if (job.status !== "failed" && job.reprint_count < 3) {
        values.set("reprint_count", job.reprint_count + 1);
        values.set("status", "queued");
        // Reproduce immediately; a manual reprint should not wait out a backoff.
        values.set("next_attempt_at", new Date());
      }
    }
    if (values.get("status") === "printed") values.set("printed_at", new Date().toISOString());

    if (values.size === 0) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: { code: "validation_error", message: "no fields to update" } });
    }

    const params = [];
    const sets = [];
    for (const [col, val] of values) {
      params.push(val);
      sets.push(`${col} = $${params.length}`);
    }

    sets.push("updated_at = now()");
    params.push(id);
    const idParam = params.length;
    params.push(req.restaurant_id);
    const result = await client.query(
      `UPDATE print_jobs SET ${sets.join(", ")} WHERE id = $${idParam} AND restaurant_id = $${params.length} RETURNING id, type, station, order_id, status, attempts, last_error, created_at, printed_at, reprint_count, reprint_reason`,
      params
    );

    await client.query("COMMIT");
    res.json({ print_job: result.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  } finally {
    client.release();
  }
}

async function retryPrintJob(req, res) {
  const { id } = req.params;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const jobResult = await client.query(
      "SELECT id, status, attempts FROM print_jobs WHERE id = $1 AND restaurant_id = $2",
      [id, req.restaurant_id]
    );
    if (jobResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "print job not found" } });
    }

    const job = jobResult.rows[0];
    if (job.status !== "failed") {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: { code: "invalid_state", message: "only failed jobs can be retried" } });
    }
    if (job.attempts >= 5) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: { code: "max_attempts", message: "maximum retry attempts exceeded" } });
    }

    const result = await client.query(
      // next_attempt_at reset: a manual retry must not sit out the backoff.
      `UPDATE print_jobs SET status = 'queued', last_error = NULL, attempts = attempts + 1, next_attempt_at = now(), updated_at = now() WHERE id = $1 AND restaurant_id = $2 RETURNING id, status, attempts, next_attempt_at`,
      [id, req.restaurant_id]
    );

    await client.query("COMMIT");
    res.json({ print_job: result.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  } finally {
    client.release();
  }
}

module.exports = {
  printHealth,
  createPrintJob, listPrintJobs, getPrintJob, updatePrintJob, retryPrintJob };
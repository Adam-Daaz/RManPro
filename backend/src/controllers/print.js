"use strict";

const { handleError } = require("../lib/http-error");

const { pool } = require("../db/pool");
const { getPrintHealth } = require("../lib/print-health");

const VALID_TYPES = ["kitchen_ticket", "receipt", "credit_note", "shift_report"];
const VALID_STATIONS = ["kitchen", "bar", "cashier"];
const VALID_STATUSES = ["queued", "printing", "printed", "failed", "cancelled"];
// A job stuck in "printing" longer than this lost its worker (crash, restart)
// and must be put back in the queue instead of blocking forever.
const STALE_PRINTING_MINUTES = 5;
// The print agent stops retrying after this many failed attempts.
const MAX_PRINT_ATTEMPTS = 5;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RECOVERY_COLUMNS = "id, type, station, order_id, status, attempts, last_error, created_at, updated_at, reprint_count";

async function createPrintJob(req, res) {
  const { type, order_id, payload, production_unit_id } = req.body;
  let { station } = req.body;
  let printerKey = null;

  // A job aimed at a production unit takes that unit's printer; the station is
  // then optional because the unit already says which kind it is.
  if (production_unit_id) {
    if (!UUID_RE.test(String(production_unit_id))) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid production_unit_id" } });
    }
    const unit = await pool.query(
      "SELECT station_kind, printer_key FROM production_units WHERE id = $1 AND restaurant_id = $2 AND is_active = TRUE",
      [production_unit_id, req.restaurant_id]
    );
    if (unit.rows.length === 0) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid production unit for this restaurant" } });
    }
    station = station || unit.rows[0].station_kind;
    printerKey = unit.rows[0].printer_key;
  }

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
        "SELECT restaurant_id FROM orders WHERE id = $1 AND restaurant_id = $2",
        [order_id, restaurantId]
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
      `INSERT INTO print_jobs (restaurant_id, type, station, order_id, payload, status, production_unit_id, printer_key)
       VALUES ($1, $2, $3, $4, $5::jsonb, 'queued', $6, $7)
       RETURNING id, type, station, order_id, status, created_at, attempts, reprint_count, production_unit_id`,
      [restaurantId, type, station, order_id || null, JSON.stringify(payload || {}), production_unit_id || null, printerKey]
    );

    await client.query("COMMIT");
    res.status(201).json({ print_job: result.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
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
  const health = await getPrintHealth(req.restaurant_id);
  res.json({ ...health, checked_at: new Date().toISOString() });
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
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

function staleMinutes(value) {
  if (value === undefined || value === "") return STALE_PRINTING_MINUTES;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1 || n > 120) return null;
  return Math.floor(n);
}

/**
 * GET /api/print/recovery - jobs a human can recover: failed jobs and jobs
 * stuck in "printing" past the stale window (their worker died).
 */
async function listPrintRecovery(req, res) {
  const minutes = staleMinutes(req.query.stale_minutes);
  if (minutes === null) {
    return res.status(400).json({ error: { code: "validation_error", message: "stale_minutes must be 1 to 120" } });
  }
  try {
    const failed = await pool.query(
      `SELECT ${RECOVERY_COLUMNS} FROM print_jobs
        WHERE restaurant_id = $1 AND status = 'failed'
        ORDER BY created_at ASC LIMIT 100`,
      [req.restaurant_id]
    );
    const stuck = await pool.query(
      `SELECT ${RECOVERY_COLUMNS} FROM print_jobs
        WHERE restaurant_id = $1 AND status = 'printing'
          AND updated_at < now() - ($2 || ' minutes')::interval
        ORDER BY created_at ASC LIMIT 100`,
      [req.restaurant_id, minutes]
    );
    res.json({ stale_minutes: minutes, failed: failed.rows, stuck: stuck.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

/**
 * POST /api/print/recovery - requeue every failed and stale job at once.
 * Optional body.ids limits the request to selected jobs. Exhausted jobs get
 * their attempt budget back, and the worker prints them on the next poll.
 */
async function recoverPrintJobs(req, res) {
  const body = req.body || {};
  const minutes = staleMinutes(body.stale_minutes);
  if (minutes === null) {
    return res.status(400).json({ error: { code: "validation_error", message: "stale_minutes must be 1 to 120" } });
  }
  let ids = null;
  if (body.ids !== undefined) {
    if (!Array.isArray(body.ids) || body.ids.length === 0 || !body.ids.every((x) => typeof x === "string" && UUID_RE.test(x))) {
      return res.status(400).json({ error: { code: "validation_error", message: "ids must be a non-empty list of job ids" } });
    }
    ids = body.ids;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const params = [req.restaurant_id, minutes, MAX_PRINT_ATTEMPTS];
    let extra = "";
    if (ids) {
      params.push(ids);
      extra = ` AND id = ANY($${params.length}::uuid[])`;
    }
    const result = await client.query(
      // Same attempt rule as a single retry: exhausted or stuck jobs get a
      // fresh budget, other failed jobs spend one attempt.
      `UPDATE print_jobs
          SET status = 'queued',
              attempts = CASE WHEN attempts >= $3 OR status = 'printing' THEN 0 ELSE attempts + 1 END,
              last_error = NULL, alerted_at = NULL, next_attempt_at = now(), updated_at = now()
        WHERE restaurant_id = $1
          AND (
            status = 'failed'
            OR (status = 'printing' AND updated_at < now() - ($2 || ' minutes')::interval)
          )${extra}
        RETURNING id, status, attempts, next_attempt_at`,
      params
    );
    await client.query("COMMIT");
    res.json({ recovered: result.rows.length, jobs: result.rows });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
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
      `SELECT id, status, attempts,
              (status = 'printing' AND updated_at < now() - ($3 || ' minutes')::interval) AS stale
         FROM print_jobs WHERE id = $1 AND restaurant_id = $2`,
      [id, req.restaurant_id, STALE_PRINTING_MINUTES]
    );
    if (jobResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "print job not found" } });
    }

    const job = jobResult.rows[0];
    if (job.status !== "failed" && !job.stale) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: { code: "invalid_state", message: "only failed or stuck jobs can be retried" } });
    }
    // A job that already spent its five automatic attempts is exactly the one
    // the print:job_failed alert is about: the manager fixed the printer and is
    // retrying by hand, so the attempt budget starts over and the alert marker
    // is cleared (a new failure must be announced again).
    const exhausted = job.attempts >= MAX_PRINT_ATTEMPTS || Boolean(job.stale);
    const result = await client.query(
      // next_attempt_at reset: a manual retry must not sit out the backoff.
      `UPDATE print_jobs SET status = 'queued', last_error = NULL,
              attempts = CASE WHEN $3 THEN 0 ELSE attempts + 1 END,
              alerted_at = NULL, next_attempt_at = now(), updated_at = now()
        WHERE id = $1 AND restaurant_id = $2
        RETURNING id, status, attempts, next_attempt_at`,
      [id, req.restaurant_id, exhausted]
    );

    await client.query("COMMIT");
    res.json({ print_job: result.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

module.exports = {
  printHealth,
  createPrintJob, listPrintJobs, getPrintJob, updatePrintJob, retryPrintJob,
  listPrintRecovery, recoverPrintJobs };
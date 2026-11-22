"use strict";

const { pool } = require("../db/pool");

/**
 * POST /api/print/jobs - Create a new print job
 * Body: { type, station, order_id, payload }
 * type: 'kitchen_ticket' | 'receipt' | 'credit_note' | 'shift_report'
 * station: 'kitchen' | 'bar' | 'cashier'
 * returns: print job record
 */
async function createPrintJob(req, res) {
  const { type, station, order_id, payload } = req.body;

  if (!type || !station) {
    return res.status(400).json({
      error: { code: "validation_error", message: "type and station are required" },
    });
  }

  // Validate type
  const validTypes = ['kitchen_ticket', 'receipt', 'credit_note', 'shift_report'];
  if (!validTypes.includes(type)) {
    return res.status(400).json({
      error: { code: "validation_error", message: `invalid type, must be one of: ${validTypes.join(", ")}` },
    });
  }

  // Validate station
  const validStations = ['kitchen', 'bar', 'cashier'];
  if (!validStations.includes(station)) {
    return res.status(400).json({
      error: { code: "validation_error", message: `invalid station, must be one of: ${validStations.join(", ")}` },
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // If order_id provided, check order exists
    if (order_id) {
      const orderResult = await client.query(
        "SELECT id, status, order_type FROM orders WHERE id = $1",
        [order_id]
      );
      if (orderResult.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
      }
    }

    // Create print job
    const restaurantId = req.restaurant_id || (order_id ? (await client.query("SELECT restaurant_id FROM orders WHERE id = $1", [order_id])).rows[0]?.restaurant_id : null);
    if (!restaurantId) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: { code: "validation_error", message: "restaurant context required" } });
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
    res.status(500).json({
      error: { code: "internal_error", message: err.message },
    });
  } finally {
    client.release();
  }
}

/**
 * GET /api/print/jobs - List print jobs with optional filters
 */
async function listPrintJobs(req, res) {
  const { status, type, station, from } = req.query;
  let query = `SELECT id, type, station, order_id, status, attempts, last_error, created_at, printed_at, reprint_count, reprint_reason FROM print_jobs`;
  const params = [];
  let paramCount = 0;

  if (status) {
    paramCount++;
    query += ` WHERE status = $${paramCount}`;
    params.push(status);
  }

  if (type) {
    paramCount++;
    query += paramCount > 1 ? ` AND type = $${paramCount}` : ` WHERE type = $${paramCount}`;
    params.push(type);
  }

  if (station) {
    paramCount++;
    query += paramCount > 1 ? ` AND station = $${paramCount}` : ` AND station = $${paramCount}`;
    params.push(station);
  }

  if (from) {
    paramCount++;
    query += paramCount > 1 ? ` AND created_at >= to_timestamp($${paramCount})` : ` WHERE created_at >= to_timestamp($${paramCount})`;
    params.push(from);
  }

  query += ` ORDER BY created_at DESC`;

  // Limit results
  query += ` LIMIT 50`;

  const result = await pool.query(query, params);
  res.json({ print_jobs: result.rows });
}

/**
 * GET /api/print/jobs/:id - Get print job by ID
 */
async function getPrintJob(req, res) {
  const { id } = req.params;

  const result = await pool.query(
    `SELECT id, type, station, order_id, status, attempts, last_error, created_at, printed_at, reprint_count, reprint_reason, payload FROM print_jobs WHERE id = $1`,
    [id]
  );

  if (result.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "print job not found" } });
  }

  res.json({ print_job: result.rows[0] });
}

/**
 * PATCH /api/print/jobs/:id - Update print job status
 * Body: { status, last_error, reprint_reason }
 */
async function updatePrintJob(req, res) {
  const { id } = req.params;
  const { status, last_error, reprint_reason } = req.body;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Check job exists
    const jobResult = await client.query(
      "SELECT id, status, attempts, reprint_count FROM print_jobs WHERE id = $1",
      [id]
    );
    if (jobResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "print job not found" } });
    }

    const job = jobResult.rows[0];
    const updateData = {};

    if (status) {
      // Validate status transitions
      if (status === 'printed' && job.status !== 'printing') {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: { code: "invalid_state", message: "cannot mark printed without starting print" },
        });
      }
      if (status === 'cancelled' && job.status === 'printed') {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: { code: "invalid_state", message: "cannot cancel a printed job" },
        });
      }
      updateData.status = status;
    }

    if (last_error) {
      updateData.last_error = last_error;
      updateData.attempts = job.attempts + 1;
    }

    if (reprint_reason) {
      updateData.reprint_reason = reprint_reason;
      if (job.status !== 'failed' && job.reprint_count < 3) {
        updateData.reprint_count = job.reprint_count + 1;
        updateData.status = 'queued';
      }
    }

    // If marking as printed, set printed_at
    if (status === 'printed') {
      updateData.printed_at = new Date().toISOString();
    }

    await client.query(
      `UPDATE print_jobs SET status = COALESCE($1, status), last_error = COALESCE($2, last_error), attempts = COALESCE(attempts, 0), reprint_reason = COALESCE($3, reprint_reason), reprint_count = COALESCE($4, reprint_count), printed_at = COALESCE($5, printed_at), updated_at = now() WHERE id = $6`,
      [status, last_error, reprint_reason, job.reprint_count + 1, new Date().toISOString(), id]
    );

    await client.query("COMMIT");

    res.json({ print_job: { id, ...updateData } });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({
      error: { code: "internal_error", message: err.message },
    });
  } finally {
    client.release();
  }
}

/**
 * POST /api/print/jobs/:id/retry - Retry a failed print job
 */
async function retryPrintJob(req, res) {
  const { id } = req.params;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Check job exists and is in failed state
    const jobResult = await client.query(
      "SELECT id, status, attempts, last_error FROM print_jobs WHERE id = $1",
      [id]
    );
    if (jobResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "print job not found" } });
    }

    const job = jobResult.rows[0];
    if (job.status !== 'failed') {
      await client.query("ROLLBACK");
      return res.status(400).json({
        error: { code: "invalid_state", message: "only failed jobs can be retried" },
      });
    }

    if (job.attempts >= 5) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        error: { code: "max_attempts", message: "maximum retry attempts exceeded" },
      });
    }

    await client.query(
      `UPDATE print_jobs SET status = 'queued', last_error = NULL, attempts = attempts + 1, updated_at = now() WHERE id = $1`,
      [id]
    );

    await client.query("COMMIT");

    res.json({ print_job: { id, status: 'queued', attempts: job.attempts + 1 } });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({
      error: { code: "internal_error", message: err.message },
    });
  } finally {
    client.release();
  }
}

module.exports = { createPrintJob, listPrintJobs, getPrintJob, updatePrintJob, retryPrintJob };
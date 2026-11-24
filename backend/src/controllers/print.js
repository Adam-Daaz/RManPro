"use strict";

const { pool } = require("../db/pool");
const { withTransaction } = require("../db/tx");
const { badRequest, notFound, conflict } = require("../lib/http-error");
const { enqueueKitchenTickets, enqueueReceipt } = require("../services/printing");

const MAX_ATTEMPTS = 5;
const JOB_COLUMNS = `id, type, order_id, station, status, attempts, last_error, printer_name, reprint_count,
  reprint_reason, created_at, printed_at, updated_at`;

/* ══ واجهة الموظفين (/api/print) ══ */

// ── GET /api/print/jobs ──────────────────────────────────────────────────────
async function listJobs(req, res) {
  const where = ["restaurant_id = $1"];
  const params = [req.restaurant_id];
  for (const f of ["status", "station", "order_id", "type"]) {
    if (req.query[f]) {
      params.push(req.query[f]);
      where.push(`${f} = $${params.length}`);
    }
  }
  params.push(Math.min(Number(req.query.limit) || 50, 200));
  const { rows } = await pool.query(
    `SELECT ${JOB_COLUMNS} FROM print_jobs WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT $${params.length}`,
    params
  );
  res.json({ jobs: rows });
}

// ── GET /api/print/jobs/:id ──────────────────────────────────────────────────
async function getJob(req, res) {
  const { rows } = await pool.query(`SELECT ${JOB_COLUMNS}, payload FROM print_jobs WHERE id = $1 AND restaurant_id = $2`, [
    req.params.id, req.restaurant_id,
  ]);
  if (!rows[0]) throw notFound("print job not found");
  res.json({ job: rows[0] });
}

// ── POST /api/print/jobs — إعادة طباعة (السبب إلزامي بعد أول طباعة) ──────────
async function createJob(req, res) {
  const { order_id: orderId, type, station, reason } = req.body;
  const jobs = await withTransaction(async (client) => {
    const { rows } = await client.query("SELECT id, status FROM orders WHERE id = $1 AND restaurant_id = $2", [orderId, req.restaurant_id]);
    if (!rows[0]) throw notFound("order not found");
    if (type === "receipt") {
      if (rows[0].status !== "paid") throw badRequest("a receipt can only be printed for a paid order");
      return [await enqueueReceipt(client, orderId, { reprintReason: reason })];
    }
    if (["pending", "cancelled"].includes(rows[0].status)) throw badRequest("kitchen tickets are printed for confirmed orders");
    const made = await enqueueKitchenTickets(client, orderId, { onlyStation: station, reprintReason: reason });
    if (!made.length) throw badRequest("no items for that station");
    return made;
  });
  res.status(201).json({ jobs });
}

// ── POST /api/print/jobs/:id/retry — مهمة فاشلة تعود للطابور من الصفر ───────
async function retryJob(req, res) {
  const { rows } = await pool.query(
    `UPDATE print_jobs SET status = 'queued', attempts = 0, updated_at = now()
      WHERE id = $1 AND restaurant_id = $2 AND status = 'failed' RETURNING ${JOB_COLUMNS}`,
    [req.params.id, req.restaurant_id]
  );
  if (!rows[0]) throw conflict("only failed jobs can be retried");
  res.json({ job: rows[0] });
}

// ── POST /api/print/jobs/:id/cancel ──────────────────────────────────────────
async function cancelJob(req, res) {
  const { rows } = await pool.query(
    `UPDATE print_jobs SET status = 'cancelled', updated_at = now()
      WHERE id = $1 AND restaurant_id = $2 AND status IN ('queued', 'failed') RETURNING ${JOB_COLUMNS}`,
    [req.params.id, req.restaurant_id]
  );
  if (!rows[0]) throw conflict("only queued or failed jobs can be cancelled");
  res.json({ job: rows[0] });
}

// ── GET /api/print/printers — الطابعات كما ظهرت في المهام (آخر 24 ساعة) ──────
async function listPrinters(req, res) {
  const { rows } = await pool.query(
    `SELECT printer_name AS name,
            COUNT(*) FILTER (WHERE status = 'printed')::int AS printed,
            MAX(printed_at) AS last_printed_at,
            MAX(updated_at) FILTER (WHERE last_error IS NOT NULL) AS last_error_at
       FROM print_jobs
      WHERE restaurant_id = $1 AND printer_name IS NOT NULL AND created_at > now() - interval '24 hours'
      GROUP BY printer_name ORDER BY printer_name`,
    [req.restaurant_id]
  );
  const { rows: queue } = await pool.query(
    `SELECT COUNT(*) FILTER (WHERE status = 'queued')::int AS queued,
            COUNT(*) FILTER (WHERE status = 'printing')::int AS printing,
            COUNT(*) FILTER (WHERE status = 'failed')::int AS failed
       FROM print_jobs WHERE restaurant_id = $1 AND status IN ('queued', 'printing', 'failed')`,
    [req.restaurant_id]
  );
  res.json({ printers: rows, queue: queue[0] });
}

/* ══ واجهة الـ agent المحلي (/printing/agent) — توكن جهاز، لا JWT ══ */

// ── POST /printing/agent/claim ───────────────────────────────────────────────
// يسحب أقدم مهمة جاهزة. إعادة المحاولة تصاعدية 2s → 10s → 60s عبر updated_at، والمهام العالقة في printing تُستعاد بعد 60s.
async function claim(req, res) {
  const { stations, printer_name: printerName } = req.body;

  await pool.query(
    `UPDATE print_jobs SET status = 'failed', last_error = 'agent timeout', updated_at = now()
      WHERE restaurant_id = $1 AND status = 'printing' AND updated_at < now() - interval '60 seconds' AND attempts >= $2`,
    [req.restaurant_id, MAX_ATTEMPTS]
  );

  const { rows } = await pool.query(
    `UPDATE print_jobs SET status = 'printing', attempts = attempts + 1, printer_name = COALESCE($3, printer_name), updated_at = now()
      WHERE id = (
        SELECT id FROM print_jobs
         WHERE restaurant_id = $1 AND station = ANY($2::text[])
           AND ((status = 'queued'
                 AND updated_at <= now() - (CASE attempts WHEN 0 THEN 0 WHEN 1 THEN 2 WHEN 2 THEN 10 ELSE 60 END) * interval '1 second')
             OR (status = 'printing' AND updated_at < now() - interval '60 seconds' AND attempts < $4))
         ORDER BY created_at, id FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING id, type, station, order_id, payload, attempts, reprint_count`,
    [req.restaurant_id, stations, printerName || null, MAX_ATTEMPTS]
  );
  res.json({ job: rows[0] || null });
}

// ── POST /printing/agent/jobs/:id/result ─────────────────────────────────────
async function reportResult(req, res) {
  const { status, error } = req.body;
  const sql =
    status === "printed"
      ? `UPDATE print_jobs SET status = 'printed', printed_at = now(), last_error = NULL, updated_at = now()
          WHERE id = $1 AND restaurant_id = $2 AND status = 'printing' RETURNING id, status, attempts`
      : `UPDATE print_jobs SET status = CASE WHEN attempts >= ${MAX_ATTEMPTS} THEN 'failed' ELSE 'queued' END,
                              last_error = $3, updated_at = now()
          WHERE id = $1 AND restaurant_id = $2 AND status = 'printing' RETURNING id, status, attempts`;
  const params = status === "printed" ? [req.params.id, req.restaurant_id] : [req.params.id, req.restaurant_id, error];
  const { rows } = await pool.query(sql, params);
  if (!rows[0]) throw conflict("job is not in printing state");
  res.json({ job: rows[0] });
}

module.exports = { listJobs, getJob, createJob, retryJob, cancelJob, listPrinters, claim, reportResult };

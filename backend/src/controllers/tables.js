"use strict";

const qrcode = require("qrcode");
const { pool } = require("../db/pool");

const ALLOWED_STATUSES = ["free", "occupied", "reserved", "cleaning"];

/**
 * GET /api/tables - List all tables for the restaurant
 */
async function listTables(req, res) {
  const restaurantId = req.restaurant_id;

  const result = await pool.query(
    `SELECT id, table_number, capacity, area, status, is_active
       FROM tables
      WHERE restaurant_id = $1 AND is_active = TRUE
      ORDER BY table_number`,
    [restaurantId]
  );

  res.json({ tables: result.rows });
}

/**
 * PATCH /api/tables/:id - Update table status
 */
async function updateTable(req, res) {
  const { id } = req.params;
  const { status } = req.body;

  if (!status || !ALLOWED_STATUSES.includes(status)) {
    return res.status(400).json({
      error: {
        code: "validation_error",
        message: `status must be one of: ${ALLOWED_STATUSES.join(", ")}`,
      },
    });
  }

  const result = await pool.query(
    `UPDATE tables
        SET status = $1, updated_at = now()
      WHERE id = $2 AND restaurant_id = $3
      RETURNING id, table_number, capacity, area, status`,
    [status, id, req.restaurant_id]
  );

  if (result.rows.length === 0) {
    return res.status(404).json({
      error: { code: "not_found", message: "table not found" },
    });
  }

  res.json({ table: result.rows[0] });
}

/**
 * GET /api/tables/:id/qr — the self-order link for this table as a QR image.
 * The cashier prints one card per table; the guest scans it and orders.
 */
async function getTableQr(req, res) {
  const result = await pool.query(
    "SELECT id, table_number FROM tables WHERE id = $1 AND restaurant_id = $2 AND is_active = TRUE",
    [req.params.id, req.restaurant_id]
  );
  if (result.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "table not found" } });
  }
  const table = result.rows[0];
  const forwarded = req.headers["x-forwarded-proto"];
  const protocol = forwarded ? String(forwarded).split(",")[0].trim() : req.protocol;
  // Behind a proxy the request host is the internal address, which no phone
  // can reach. Prefer the page that asked, then an explicit public URL.
  // The page sends its own address: behind a preview proxy the request headers
  // carry the internal host, which no phone can open.
  const asked = typeof req.query.origin === "string" ? req.query.origin : "";
  let origin = process.env.PUBLIC_BASE_URL || (/\./.test(asked) ? asked : null) || req.headers.origin;
  if (!origin && req.headers.referer) {
    try {
      origin = new URL(req.headers.referer).origin;
    } catch (err) {
      origin = null;
    }
  }
  origin = (origin || `${protocol}://${req.get("host")}`).replace(/\/$/, "");
  const url = `${origin}/self-order.html?table=${table.id}`;
  try {
    const dataUrl = await qrcode.toDataURL(url, { width: 512, margin: 1 });
    res.json({ table, url, qr_png: dataUrl });
  } catch (err) {
    res.status(500).json({ error: { code: "qr_failed", message: "could not build the QR image" } });
  }
}

module.exports = { listTables, updateTable, getTableQr };
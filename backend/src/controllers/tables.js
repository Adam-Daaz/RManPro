"use strict";

const qrcode = require("qrcode");
const { pool } = require("../db/pool");

const ALLOWED_STATUSES = ["free", "occupied", "reserved", "cleaning"];

/**
 * GET /api/tables - List all tables for the restaurant.
 *
 * A table is late when its oldest open bill has waited longer than the
 * attention limit: the branch setting, else the restaurant alert limit.
 * The server decides, so the till only has to colour the button.
 */
async function listTables(req, res) {
  const restaurantId = req.restaurant_id;

  const result = await pool.query(
    `WITH limits AS (
       SELECT COALESCE(
         (SELECT NULLIF(b.settings->>'table_attention_minutes', '')::int
            FROM branches b
           WHERE b.restaurant_id = $1 AND b.is_default
           LIMIT 1),
         (SELECT NULLIF(r.settings->'alerts'->>'overdue_minutes', '')::int
            FROM restaurants r
           WHERE r.id = $1),
         20) AS minutes
     )
     SELECT t.id, t.table_number, t.capacity, t.area, t.status, t.is_active,
            o.id AS open_order_id,
            CASE WHEN o.id IS NULL THEN NULL
                 ELSE FLOOR(EXTRACT(EPOCH FROM (now() - o.created_at)) / 60)::int
            END AS open_minutes,
            l.minutes AS attention_minutes,
            (o.id IS NOT NULL
              AND now() - o.created_at >= make_interval(mins => l.minutes)) AS is_late
       FROM tables t
       CROSS JOIN limits l
       LEFT JOIN LATERAL (
         SELECT o.id, o.created_at
           FROM orders o
          WHERE o.table_id = t.id
            AND o.restaurant_id = t.restaurant_id
            AND o.payment_status <> 'paid'
            AND o.status NOT IN ('paid', 'cancelled', 'served', 'delivered', 'failed')
          ORDER BY o.created_at
          LIMIT 1
       ) o ON TRUE
      WHERE t.restaurant_id = $1 AND t.is_active = TRUE
      ORDER BY t.table_number`,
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
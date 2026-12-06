"use strict";

const crypto = require("node:crypto");
const { pool } = require("../db/pool");
const { encodeQrTlv, hashInvoice } = require("../services/zatca");
const { computeTax } = require("../services/tax");

async function fetchOrderWithItems(orderId, restaurantId) {
  const orderRes = await pool.query(
    `SELECT o.*, r.name AS restaurant_name, r.legal_name, r.vat_number AS seller_vat,
            r.address AS seller_address, r.tax_mode AS rest_tax_mode, r.tax_rate AS rest_tax_rate
       FROM orders o
       JOIN restaurants r ON r.id = o.restaurant_id
      WHERE o.id = $1 AND o.restaurant_id = $2`,
    [orderId, restaurantId]
  );
  if (orderRes.rows.length === 0) return null;
  const order = orderRes.rows[0];

  const itemsRes = await pool.query(
    `SELECT id, name_snapshot, unit_price, qty, modifier_delta, line_discount,
            line_tax_rate, line_tax_amount, line_total
       FROM order_items
      WHERE order_id = $1
      ORDER BY sort_order, created_at`,
    [orderId]
  );
  order.items = itemsRes.rows;
  return order;
}

function invoiceType(order) {
  return order.buyer_vat_number ? "standard" : "simplified";
}

async function issueInvoice(req, res) {
  const { id } = req.params;
  const restaurantId = req.restaurant_id;

  const order = await fetchOrderWithItems(id, restaurantId);
  if (!order) {
    return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
  }

  // Idempotent: already issued.
  if (order.invoice_number) {
    return res.json({ invoice: await buildInvoice(order) });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const year = new Date().getFullYear();
    const prefix = `${year}-`;
    const numRes = await client.query(
      "SELECT allocate_invoice_number($1, $2, $3) AS num",
      [restaurantId, year, prefix]
    );
    const invoiceNumber = numRes.rows[0].num;
    const invoiceUuid = crypto.randomUUID();

    const type = invoiceType(order);
    const issuedAt = new Date().toISOString();

    // QR payload (simplified invoice, 5 tags).
    const sellerName = order.legal_name || order.restaurant_name || "";
    const vatNumber = order.seller_vat || "";
    const total = Number(order.grand_total || 0);
    const tax = Number(order.tax_amount || 0);
    const qr = encodeQrTlv({
      sellerName,
      vatNumber,
      timestamp: issuedAt,
      total,
      tax,
    });

    const canonical = `${invoiceNumber}|${invoiceUuid}|${total}|${tax}|${issuedAt}`;
    const hash = hashInvoice(canonical);

    await client.query(
      `UPDATE orders
          SET invoice_number = $1,
              invoice_uuid = $2,
              invoice_hash = $3,
              qr_payload = $4,
              invoice_type = $5,
              issued_at = $6
        WHERE id = $7 AND restaurant_id = $8`,
      [invoiceNumber, invoiceUuid, hash, qr, type, issuedAt, id, restaurantId]
    );

    // Submission tracking: generation phase.
    await client.query(
      `INSERT INTO invoice_submissions (restaurant_id, order_id, invoice_uuid, phase, status)
       VALUES ($1, $2, $3, 'generation', 'accepted')
       ON CONFLICT (order_id, phase) DO NOTHING`,
      [restaurantId, id, invoiceUuid]
    );

    await client.query("COMMIT");

    order.invoice_number = invoiceNumber;
    order.invoice_uuid = invoiceUuid;
    order.invoice_hash = hash;
    order.qr_payload = qr;
    order.invoice_type = type;
    order.issued_at = issuedAt;

    res.status(201).json({ invoice: await buildInvoice(order) });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  } finally {
    client.release();
  }
}

async function buildInvoice(order) {
  const items = (order.items || []).map((it) => ({
    id: it.id,
    name: it.name_snapshot,
    unit_price: Number(it.unit_price),
    qty: Number(it.qty),
    line_total: Number(it.line_total),
    line_tax_rate: Number(it.line_tax_rate),
    line_tax_amount: Number(it.line_tax_amount),
  }));

  const tax = computeTax(Number(order.subtotal || 0), Number(order.tax_rate || 0), order.tax_mode);

  return {
    order_id: order.id,
    invoice_number: order.invoice_number,
    invoice_uuid: order.invoice_uuid,
    invoice_hash: order.invoice_hash,
    invoice_type: order.invoice_type,
    issued_at: order.issued_at,
    qr_payload: order.qr_payload,
    seller: {
      name: order.legal_name || order.restaurant_name,
      vat_number: order.seller_vat,
      address: order.seller_address,
    },
    buyer: {
      name: order.buyer_name,
      vat_number: order.buyer_vat_number,
    },
    totals: {
      subtotal: Number(order.subtotal || 0),
      discount_total: Number(order.discount_total || 0),
      tax_mode: order.tax_mode,
      tax_rate: Number(order.tax_rate || 0),
      tax_amount: Number(order.tax_amount || 0),
      service_charge: Number(order.service_charge || 0),
      delivery_fee: Number(order.delivery_fee || 0),
      grand_total: Number(order.grand_total || 0),
      computed: tax,
    },
    items,
  };
}

async function getInvoice(req, res) {
  const { id } = req.params;
  const restaurantId = req.restaurant_id;

  const order = await fetchOrderWithItems(id, restaurantId);
  if (!order) {
    return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
  }
  if (!order.invoice_number) {
    return res.status(404).json({ error: { code: "not_issued", message: "invoice not issued yet" } });
  }
  res.json({ invoice: await buildInvoice(order) });
}

async function getQr(req, res) {
  // :id may be an order id or a submission id. Try submission first.
  const { id } = req.params;
  const restaurantId = req.restaurant_id;

  // Try as submission id.
  let orderId = id;
  const sub = await pool.query(
    "SELECT order_id FROM invoice_submissions WHERE id = $1 AND restaurant_id = $2",
    [id, restaurantId]
  );
  if (sub.rows.length > 0) orderId = sub.rows[0].order_id;

  const order = await fetchOrderWithItems(orderId, restaurantId);
  if (!order || !order.qr_payload) {
    return res.status(404).json({ error: { code: "not_found", message: "qr not available" } });
  }
  res.json({ qr: order.qr_payload, invoice_number: order.invoice_number });
}

async function listInvoices(req, res) {
  const restaurantId = req.restaurant_id;
  const { from, to, status } = req.query;

  const conditions = ["restaurant_id = $1"];
  const params = [restaurantId];
  if (from) {
    params.push(from);
    conditions.push(`created_at >= $${params.length}::timestamptz`);
  }
  if (to) {
    params.push(to);
    conditions.push(`created_at <= $${params.length}::timestamptz`);
  }
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }

  const result = await pool.query(
    `SELECT id, order_id, invoice_uuid, phase, status, attempts, last_error,
            xml_hash, submitted_at, created_at, updated_at
       FROM invoice_submissions
      WHERE ${conditions.join(" AND ")}
      ORDER BY created_at DESC
      LIMIT 100`,
    params
  );
  res.json({ invoices: result.rows });
}

async function retrySubmission(req, res) {
  const { id } = req.params;
  const restaurantId = req.restaurant_id;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const subRes = await client.query(
      "SELECT id, order_id, attempts, status FROM invoice_submissions WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
      [id, restaurantId]
    );
    if (subRes.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "submission not found" } });
    }
    const sub = subRes.rows[0];
    if (sub.attempts >= 10) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: { code: "max_attempts", message: "maximum retry attempts exceeded" } });
    }

    await client.query(
      `UPDATE invoice_submissions
          SET attempts = attempts + 1,
              status = 'accepted',
              submitted_at = now(),
              last_error = NULL,
              updated_at = now()
        WHERE id = $1 AND restaurant_id = $2`,
      [id, restaurantId]
    );

    // Also mark the order's submission? already tracked.

    await client.query("COMMIT");
    const updated = await pool.query(
      "SELECT id, order_id, invoice_uuid, phase, status, attempts, submitted_at FROM invoice_submissions WHERE id = $1",
      [id]
    );
    res.json({ submission: updated.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: { code: "internal_error", message: err.message } });
  } finally {
    client.release();
  }
}

module.exports = {
  issueInvoice,
  getInvoice,
  getQr,
  listInvoices,
  retrySubmission,
};
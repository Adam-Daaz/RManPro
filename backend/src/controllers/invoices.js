"use strict";

const crypto = require("node:crypto");
const { pool } = require("../db/pool");
const {
  encodeQrTlv,
  hashInvoice,
  environment: zatcaEnvironment,
  buildInvoiceXml,
  submitToZatca,
  onboardCompliance,
  computeBackoff,
} = require("../services/zatca");

async function fetchOrderWithItems(orderId, restaurantId, db = pool, { lock = false } = {}) {
  const orderRes = await db.query(
    `SELECT o.*, r.name AS restaurant_name, r.legal_name, r.vat_number AS seller_vat,
            r.address AS seller_address
       FROM orders o
       JOIN restaurants r ON r.id = o.restaurant_id
      WHERE o.id = $1 AND o.restaurant_id = $2${lock ? " FOR UPDATE" : ""}`,
    [orderId, restaurantId]
  );
  if (orderRes.rows.length === 0) return null;
  const order = orderRes.rows[0];

  const itemsRes = await db.query(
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

async function getStoredCsid(restaurantId, env) {
  const r = await pool.query(
    "SELECT csid FROM zatca_credentials WHERE restaurant_id = $1 AND environment = $2",
    [restaurantId, env]
  );
  return r.rows[0]?.csid || process.env.ZATCA_CSID || null;
}

async function upsertCsid(restaurantId, env, csid, certificate) {
  await pool.query(
    `INSERT INTO zatca_credentials (restaurant_id, environment, csid, certificate_pem, status)
     VALUES ($1, $2, $3, $4, 'active')
     ON CONFLICT (restaurant_id, environment)
     DO UPDATE SET csid = EXCLUDED.csid, certificate_pem = EXCLUDED.certificate_pem,
                   onboarded_at = now(), status = 'active'`,
    [restaurantId, env, csid, certificate || null]
  );
}

async function issueInvoice(req, res) {
  const { id } = req.params;
  const restaurantId = req.restaurant_id;

  const client = await pool.connect();
  let order;
  let invoiceNumber;
  let invoiceUuid;
  let type;
  let issuedAt;
  let hash;
  let qr;
  let signedXmlHash;
  try {
    await client.query("BEGIN");

    order = await fetchOrderWithItems(id, restaurantId, client, { lock: true });
    if (!order) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
    }

    // Idempotent: already issued.
    if (order.invoice_number) {
      await client.query("COMMIT");
      return res.json({ invoice: await buildInvoice(order) });
    }

    const year = new Date().getFullYear();
    const prefix = `${year}-`;
    const numRes = await client.query(
      "SELECT allocate_invoice_number($1, $2, $3) AS num",
      [restaurantId, year, prefix]
    );
    invoiceNumber = numRes.rows[0].num;
    invoiceUuid = crypto.randomUUID();
    type = invoiceType(order);
    issuedAt = new Date().toISOString();

    const sellerName = order.legal_name || order.restaurant_name || "";
    const vatNumber = order.seller_vat || "";
    const total = Number(order.grand_total || 0);
    const tax = Number(order.tax_amount || 0);
    qr = encodeQrTlv({ sellerName, vatNumber, timestamp: issuedAt, total, tax });
    hash = hashInvoice(`${invoiceNumber}|${invoiceUuid}|${total}|${tax}|${issuedAt}`);

    await client.query(
      `UPDATE orders
          SET invoice_number = $1, invoice_uuid = $2, invoice_hash = $3,
              qr_payload = $4, invoice_type = $5, issued_at = $6
        WHERE id = $7 AND restaurant_id = $8`,
      [invoiceNumber, invoiceUuid, hash, qr, type, issuedAt, id, restaurantId]
    );

    order.invoice_number = invoiceNumber;
    order.invoice_uuid = invoiceUuid;
    order.invoice_hash = hash;
    order.qr_payload = qr;
    order.invoice_type = type;
    order.issued_at = issuedAt;

    const invoice = await buildInvoice(order);
    const xml = buildInvoiceXml(invoice);
    signedXmlHash = hashInvoice(xml);

    const csid = await getStoredCsid(restaurantId, zatcaEnvironment());
    await client.query(
      `INSERT INTO invoice_submissions
         (restaurant_id, order_id, invoice_uuid, phase, status, environment, csid, signed_xml_hash)
       VALUES ($1, $2, $3, 'generation', 'pending', $4, $5, $6)
       ON CONFLICT (order_id, phase) DO NOTHING`,
      [restaurantId, id, invoiceUuid, zatcaEnvironment(), csid, signedXmlHash]
    );

    await client.query("COMMIT");

    // Submit outside transaction (mock fallback when not configured).
    const submission = await pool.query(
      "SELECT id FROM invoice_submissions WHERE order_id = $1 AND phase = 'generation'",
      [id]
    );
    const submissionId = submission.rows[0]?.id;
    const result = await submitToZatca({
      xml,
      csid,
      secret: process.env.ZATCA_SECRET,
      invoiceType: type,
    });

    if (submissionId) {
      if (result.ok) {
        await pool.query(
          `UPDATE invoice_submissions
              SET status = $1, attempts = attempts + 1, submitted_at = now(),
                  response_code = $2, response_message = $3, zatca_uuid = $4,
                  next_retry_at = NULL, backoff_seconds = 0, updated_at = now()
            WHERE id = $5`,
          [result.status || "accepted", result.code, result.message, result.zatcaUuid, submissionId]
        );
      } else {
        const backoff = computeBackoff(1);
        await pool.query(
          `UPDATE invoice_submissions
              SET status = 'rejected', attempts = attempts + 1, submitted_at = now(),
                  response_code = $1, response_message = $2,
                  next_retry_at = now() + ($3 || 0) * interval '1 second',
                  backoff_seconds = $3, updated_at = now()
            WHERE id = $4`,
          [result.code, result.message, backoff, submissionId]
        );
      }
    }

    res.status(201).json({ invoice });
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

  return {
    order_id: order.id,
    invoice_number: order.invoice_number,
    invoice_uuid: order.invoice_uuid,
    invoice_hash: order.invoice_hash,
    invoice_type: order.invoice_type,
    issued_at: order.issued_at ? new Date(order.issued_at).toISOString() : null,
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
  const { id } = req.params;
  const restaurantId = req.restaurant_id;

  let orderId = id;
  const sub = await pool.query(
    "SELECT order_id FROM invoice_submissions WHERE id = $1 AND restaurant_id = $2",
    [id, restaurantId]
  );
  if (sub.rows.length) orderId = sub.rows[0].order_id;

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
            environment, csid, zatca_uuid, response_code, response_message,
            signed_xml_hash, next_retry_at, backoff_seconds,
            submitted_at, created_at, updated_at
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

  const subRes = await pool.query(
    "SELECT id, order_id, attempts, status, next_retry_at, invoice_uuid FROM invoice_submissions WHERE id = $1 AND restaurant_id = $2",
    [id, restaurantId]
  );
  if (subRes.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "submission not found" } });
  }
  const sub = subRes.rows[0];
  if (sub.attempts >= 10) {
    return res.status(400).json({ error: { code: "max_attempts", message: "maximum retry attempts exceeded" } });
  }
  if (sub.next_retry_at && new Date(sub.next_retry_at).getTime() > Date.now()) {
    const retryAfter = Math.ceil((new Date(sub.next_retry_at).getTime() - Date.now()) / 1000);
    return res.status(429).json({ error: { code: "retry_not_due", message: "retry backoff not elapsed" }, retry_after: retryAfter });
  }

  // Rebuild invoice XML from the order.
  const order = await fetchOrderWithItems(sub.order_id, restaurantId, pool, { lock: false });
  if (!order || !order.invoice_number) {
    return res.status(404).json({ error: { code: "not_found", message: "order or invoice not found" } });
  }
  const invoice = await buildInvoice(order);
  const xml = buildInvoiceXml(invoice);
  const csid = await getStoredCsid(restaurantId, zatcaEnvironment());

  const result = await submitToZatca({
    xml,
    csid,
    secret: process.env.ZATCA_SECRET,
    invoiceType: order.invoice_type,
  });

  if (result.ok) {
    const updated = await pool.query(
      `UPDATE invoice_submissions
          SET attempts = attempts + 1,
              status = $1,
              submitted_at = now(),
              response_code = $2,
              response_message = $3,
              zatca_uuid = COALESCE($4, zatca_uuid),
              next_retry_at = NULL,
              backoff_seconds = 0,
              updated_at = now()
        WHERE id = $5 AND restaurant_id = $6
        RETURNING id, order_id, invoice_uuid, phase, status, attempts, submitted_at`,
      [result.status || "accepted", result.code, result.message, result.zatcaUuid, id, restaurantId]
    );
    return res.json({ submission: updated.rows[0] });
  }

  const backoff = computeBackoff(sub.attempts + 1);
  const updated = await pool.query(
    `UPDATE invoice_submissions
        SET attempts = attempts + 1,
            status = 'rejected',
            submitted_at = now(),
            response_code = $1,
            response_message = $2,
            next_retry_at = now() + ($3 || 0) * interval '1 second',
            backoff_seconds = $3,
            updated_at = now()
      WHERE id = $4 AND restaurant_id = $5
      RETURNING id, order_id, invoice_uuid, phase, status, attempts, submitted_at, next_retry_at, backoff_seconds`,
    [result.code, result.message, backoff, id, restaurantId]
  );
  res.status(502).json({ submission: updated.rows[0], error: { code: result.code, message: result.message } });
}

async function onboardCsid(req, res) {
  const restaurantId = req.restaurant_id;
  const { environment: env, otp, csr, csid, certificate } = req.body || {};
  const targetEnv = env || zatcaEnvironment();

  if (otp && csr) {
    const result = await onboardCompliance({ otp, csr, environment: targetEnv });
    if (result.ok && result.csid) {
      await upsertCsid(restaurantId, targetEnv, result.csid, result.certificate);
    }
    return res.status(result.ok ? 200 : 502).json({
      onboarding: result,
      note: result.ok
        ? "Store the returned secret in ZATCA_SECRET (env/secret store). It is not persisted in the database."
        : "Onboarding failed",
    });
  }

  if (csid) {
    await upsertCsid(restaurantId, targetEnv, csid, certificate);
    return res.status(200).json({ message: "CSID metadata stored. Secret must be provided via env/secret store." });
  }

  return res.status(400).json({ error: { code: "validation_error", message: "otp+csr or csid is required" } });
}

module.exports = {
  issueInvoice,
  getInvoice,
  getQr,
  listInvoices,
  retrySubmission,
  onboardCsid,
};
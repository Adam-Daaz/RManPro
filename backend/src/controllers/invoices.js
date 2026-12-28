"use strict";

const { handleError } = require("../lib/http-error");

const crypto = require("node:crypto");
const { pool } = require("../db/pool");
const { systemPool } = require("../db/system-pool");
const { runWithTenant } = require("../db/tenant-context");
const { deliverReceipt } = require("../services/receipts");
const { computeFeeTax, roundMoney } = require("../services/tax");
const {
  encodeQrTlv,
  hashInvoice,
  environment: zatcaEnvironment,
  buildInvoiceXml,
  signXml,
  submitToZatca,
  onboardCompliance,
  onboardProduction,
  generateCsr,
  certificateExpiry,
  computeBackoff,
  isLiveConfigured,
} = require("../services/zatca");

async function fetchOrderWithItems(orderId, restaurantId, db = pool, { lock = false } = {}) {
  const orderRes = await db.query(
    `SELECT o.*, r.name AS restaurant_name, r.legal_name, r.vat_number AS seller_vat,
            r.address AS seller_address, r.currency AS currency,
            r.delivery_fee_taxable, r.service_charge_taxable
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
      WHERE order_id = $1 AND restaurant_id = $2
      ORDER BY sort_order, created_at`,
    [orderId, restaurantId]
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

async function upsertCsid(restaurantId, env, csid, certificate, opts = {}) {
  const expiry =
    opts.expiresAt ||
    (opts.binarySecurityToken ? certificateExpiry(opts.binarySecurityToken) : null);
  await pool.query(
    `INSERT INTO zatca_credentials
       (restaurant_id, environment, csid, certificate_pem, status, csid_type, compliance_request_id, expires_at, issuer)
     VALUES ($1, $2, $3, $4, 'active', $5, $6, $7, $8)
     ON CONFLICT (restaurant_id, environment)
     DO UPDATE SET csid = EXCLUDED.csid,
                   certificate_pem = EXCLUDED.certificate_pem,
                   status = 'active',
                   csid_type = EXCLUDED.csid_type,
                   compliance_request_id = EXCLUDED.compliance_request_id,
                   expires_at = EXCLUDED.expires_at,
                   issuer = EXCLUDED.issuer,
                   onboarded_at = now()`,
    [
      restaurantId,
      env,
      csid,
      certificate || null,
      opts.csidType || "compliance",
      opts.complianceRequestId || null,
      expiry,
      opts.issuer || null,
    ]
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

    const counterMatch = String(invoiceNumber).match(/(\d+)$/);
    const invoiceCounter = counterMatch ? Number(counterMatch[1]) : null;
    const prevHashRes = await client.query(
      `SELECT invoice_hash FROM orders
        WHERE restaurant_id = $1 AND invoice_uuid IS NOT NULL
        ORDER BY issued_at DESC NULLS LAST, id DESC
        LIMIT 1`,
      [restaurantId]
    );
    const previousInvoiceHash = prevHashRes.rows[0]?.invoice_hash || null;

    const sellerName = order.legal_name || order.restaurant_name || "";
    const vatNumber = order.seller_vat || "";
    const total = Number(order.grand_total || 0);
    const tax = Number(order.tax_amount || 0);
    qr = encodeQrTlv({ sellerName, vatNumber, timestamp: issuedAt, total, tax });
    hash = hashInvoice(`${invoiceNumber}|${invoiceUuid}|${total}|${tax}|${issuedAt}`);

    await client.query(
      `UPDATE orders
          SET invoice_number = $1, invoice_uuid = $2, invoice_hash = $3,
              qr_payload = $4, invoice_type = $5, issued_at = $6,
              invoice_counter = $9, previous_invoice_hash = $10
        WHERE id = $7 AND restaurant_id = $8`,
      [invoiceNumber, invoiceUuid, hash, qr, type, issuedAt, id, restaurantId, invoiceCounter, previousInvoiceHash]
    );

    order.invoice_number = invoiceNumber;
    order.invoice_uuid = invoiceUuid;
    order.invoice_hash = hash;
    order.qr_payload = qr;
    order.invoice_type = type;
    order.issued_at = issuedAt;
    order.invoice_counter = invoiceCounter;
    order.previous_invoice_hash = previousInvoiceHash;

    const invoice = await buildInvoice(order);
    const xml = buildInvoiceXml(invoice);
    const signed = signXml(xml, process.env.ZATCA_PRIVATE_KEY || null);
    signedXmlHash = signed.hash;

    // Phase 2 QR: append hash/signature/public key when the signing key produces
    // values that fit the one-byte TLV length. RSA signatures exceed 255 bytes,
    // so such a receipt keeps its phase 1 QR instead of a corrupt one.
    if (signed.signature && signed.publicKey) {
      try {
        qr = encodeQrTlv({
          sellerName,
          vatNumber,
          timestamp: issuedAt,
          total,
          tax,
          invoiceHash: Buffer.from(signed.hash, "hex").toString("base64"),
          signature: signed.signature,
          publicKey: signed.publicKey,
          stamp: process.env.ZATCA_STAMP_SIGNATURE || null,
        });
        order.qr_payload = qr;
        await client.query(
          "UPDATE orders SET qr_payload = $1 WHERE id = $2 AND restaurant_id = $3",
          [qr, id, restaurantId]
        );
      } catch (qrErr) {
        if (req.log && typeof req.log.warn === "function") {
          req.log.warn({ err: qrErr.message }, "phase 2 QR not generated; keeping phase 1 QR");
        }
      }
    }

    const csid = await getStoredCsid(restaurantId, zatcaEnvironment());
    await client.query(
      `INSERT INTO invoice_submissions
         (restaurant_id, order_id, invoice_uuid, phase, status, environment, csid, signed_xml_hash, signature)
       VALUES ($1, $2, $3, 'generation', 'pending', $4, $5, $6, $7)
       ON CONFLICT (order_id, phase) DO NOTHING`,
      [restaurantId, id, invoiceUuid, zatcaEnvironment(), csid, signedXmlHash, signed.signature]
    );

    await client.query("COMMIT");

    // Submit outside transaction (mock fallback when not configured).
    const submission = await pool.query(
      "SELECT id FROM invoice_submissions WHERE order_id = $1 AND phase = 'generation' AND restaurant_id = $2",
      [id, restaurantId]
    );
    const submissionId = submission.rows[0]?.id;
    const result = await submitToZatca({
      xml: signed.xml,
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
            WHERE id = $5 AND restaurant_id = $6`,
          [result.status || "accepted", result.code, result.message, result.zatcaUuid, submissionId, restaurantId]
        );
      } else {
        const backoff = computeBackoff(1);
        await pool.query(
          `UPDATE invoice_submissions
              SET status = 'rejected', attempts = attempts + 1, submitted_at = now(),
                  response_code = $1, response_message = $2,
                  next_retry_at = now() + ($3 || 0) * interval '1 second',
                  backoff_seconds = $3, updated_at = now()
            WHERE id = $4 AND restaurant_id = $5`,
          [result.code, result.message, backoff, submissionId, restaurantId]
        );
      }
    }

    // E-receipt delivery is async and must not block issuance. The attempt is
    // recorded in receipt_deliveries by deliverReceipt().
    setImmediate(() => {
      deliverReceipt({ invoice, order, restaurantId }).catch((err) => {
        console.error("e-receipt delivery failed:", err.message);
      });
    });

    res.status(201).json({ invoice });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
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
    tax_category: Number(it.line_tax_rate) > 0 ? "S" : "Z",
  }));

  // Fees are taxable supplies and recalc_order_total already puts their VAT in
  // tax_amount. UBL needs them as invoice lines too, or the line VAT no longer
  // adds up to the invoice TaxTotal and a clearance request is rejected.
  const rate = Number(order.tax_rate || 0);
  const feeLines = [];
  const addFeeLine = (id, name, amount, taxable) => {
    const isTaxable = taxable !== false;
    const fee = computeFeeTax({
      amount,
      taxRate: rate,
      taxMode: order.tax_mode,
      taxable: isTaxable,
    });
    if (fee.gross <= 0) return;
    feeLines.push({
      id,
      name,
      unit_price: fee.net,
      qty: 1,
      line_total: fee.net,
      line_tax_rate: fee.rate,
      line_tax_amount: fee.tax,
      // An untaxed fee is outside the scope of VAT, not zero-rated.
      tax_category: isTaxable ? (fee.rate > 0 ? "S" : "Z") : "O",
      is_fee: true,
    });
  };
  addFeeLine("delivery-fee", "رسوم التوصيل", Number(order.delivery_fee || 0), order.delivery_fee_taxable);
  addFeeLine("service-charge", "رسوم الخدمة", Number(order.service_charge || 0), order.service_charge_taxable);

  const feeNet = roundMoney(feeLines.reduce((sum, line) => sum + line.line_total, 0));

  // A credit note must reference the invoice it reverses; ZATCA expects it in
  // cac:BillingReference, not only in the internal credit_note_of column.
  let billingReference = null;
  if ((order.document_type || "invoice") === "credit_note" && order.credit_note_of) {
    const orig = await pool.query(
      "SELECT invoice_number, invoice_uuid FROM orders WHERE id = $1 AND restaurant_id = $2",
      [order.credit_note_of, order.restaurant_id]
    );
    if (orig.rows[0]?.invoice_number) {
      billingReference = {
        id: orig.rows[0].invoice_number,
        uuid: orig.rows[0].invoice_uuid || null,
      };
    }
  }

  return {
    order_id: order.id,
    invoice_number: order.invoice_number,
    invoice_uuid: order.invoice_uuid,
    invoice_hash: order.invoice_hash,
    invoice_type: order.invoice_type,
    currency: order.currency || "SAR",
    document_type: order.document_type || "invoice",
    billing_reference: billingReference,
    invoice_counter: order.invoice_counter,
    previous_invoice_hash: order.previous_invoice_hash,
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
      // Net of the fees as well: UBL LineExtensionAmount/TaxExclusiveAmount.
      tax_exclusive: roundMoney(Number(order.subtotal || 0) + feeNet),
      grand_total: Number(order.grand_total || 0),
    },
    items: [...items, ...feeLines],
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

async function listReceiptDeliveries(req, res) {
  const { id } = req.params;
  const submission = await pool.query(
    "SELECT order_id FROM invoice_submissions WHERE id = $1 AND restaurant_id = $2",
    [id, req.restaurant_id]
  );
  if (submission.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "invoice not found" } });
  }
  const result = await pool.query(
    `SELECT id, order_id, invoice_number, channel, provider, status, attempts,
            last_error, sent_at, created_at
       FROM receipt_deliveries
      WHERE order_id = $1 AND restaurant_id = $2
      ORDER BY created_at DESC`,
    [submission.rows[0].order_id, req.restaurant_id]
  );
  res.json({ deliveries: result.rows });
}

async function listInvoices(req, res) {
  const restaurantId = req.restaurant_id;
  const { from, to, status } = req.query;

  const filters = [];
  const params = [restaurantId];
  if (from) {
    params.push(from);
    filters.push(`created_at >= $${params.length}::timestamptz`);
  }
  if (to) {
    params.push(to);
    filters.push(`created_at <= $${params.length}::timestamptz`);
  }
  if (status) {
    params.push(status);
    filters.push(`status = $${params.length}`);
  }

  const result = await pool.query(
    `SELECT id, order_id, invoice_uuid, phase, status, attempts, last_error,
            environment, csid, zatca_uuid, response_code, response_message,
            signed_xml_hash, next_retry_at, backoff_seconds,
            submitted_at, created_at, updated_at
       FROM invoice_submissions
      WHERE restaurant_id = $1${filters.length ? " AND " + filters.join(" AND ") : ""}
      ORDER BY created_at DESC
      LIMIT 100`,
    params
  );
  res.json({ invoices: result.rows });
}

async function processSubmission(id, restaurantId) {
  const subRes = await pool.query(
    "SELECT id, order_id, attempts, status, next_retry_at, invoice_uuid FROM invoice_submissions WHERE id = $1 AND restaurant_id = $2",
    [id, restaurantId]
  );
  if (subRes.rows.length === 0) {
    return { notFound: true };
  }
  const sub = subRes.rows[0];
  if (sub.attempts >= 10) {
    return { maxAttempts: true, submission: sub };
  }
  if (sub.next_retry_at && new Date(sub.next_retry_at).getTime() > Date.now()) {
    const retryAfter = Math.ceil((new Date(sub.next_retry_at).getTime() - Date.now()) / 1000);
    return { notDue: true, retryAfter, submission: sub };
  }

  const order = await fetchOrderWithItems(sub.order_id, restaurantId, pool, { lock: false });
  if (!order || !order.invoice_number) {
    return { notFound: true };
  }
  const invoice = await buildInvoice(order);
  const xml = buildInvoiceXml(invoice);
  const signed = signXml(xml, process.env.ZATCA_PRIVATE_KEY || null);
  const csid = await getStoredCsid(restaurantId, zatcaEnvironment());

  const result = await submitToZatca({
    xml: signed.xml,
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
              signed_xml_hash = $7,
              signature = $8,
              next_retry_at = NULL,
              backoff_seconds = 0,
              updated_at = now()
        WHERE id = $5 AND restaurant_id = $6
        RETURNING id, order_id, invoice_uuid, phase, status, attempts, submitted_at`,
      [result.status || "accepted", result.code, result.message, result.zatcaUuid, id, restaurantId, signed.hash, signed.signature]
    );
    return { ok: true, submission: updated.rows[0], result };
  }

  const backoff = computeBackoff(sub.attempts + 1);
  const updated = await pool.query(
    `UPDATE invoice_submissions
        SET attempts = attempts + 1,
            status = 'rejected',
            submitted_at = now(),
            response_code = $1,
            response_message = $2,
            signed_xml_hash = $6,
            signature = $7,
            next_retry_at = now() + ($3 || 0) * interval '1 second',
            backoff_seconds = $3,
            updated_at = now()
      WHERE id = $4 AND restaurant_id = $5
      RETURNING id, order_id, invoice_uuid, phase, status, attempts, submitted_at, next_retry_at, backoff_seconds`,
    [result.code, result.message, backoff, id, restaurantId, signed.hash, signed.signature]
  );
  return { ok: false, submission: updated.rows[0], result };
}

async function retrySubmission(req, res) {
  const { id } = req.params;
  const restaurantId = req.restaurant_id;
  const outcome = await processSubmission(id, restaurantId);
  if (outcome.notFound) {
    return res.status(404).json({ error: { code: "not_found", message: "submission not found" } });
  }
  if (outcome.maxAttempts) {
    return res.status(400).json({ error: { code: "max_attempts", message: "maximum retry attempts exceeded" } });
  }
  if (outcome.notDue) {
    return res.status(429).json({ error: { code: "retry_not_due", message: "retry backoff not elapsed" }, retry_after: outcome.retryAfter });
  }
  if (outcome.ok) {
    return res.json({ submission: outcome.submission });
  }
  return res.status(502).json({ submission: outcome.submission, error: { code: outcome.result.code, message: outcome.result.message } });
}

async function processDueSubmissions(limit = 25) {
  // Scheduler path: find due submissions across tenants, then retry each one
  // inside its own tenant context on the normal pool.
  const due = await systemPool.query(
    `SELECT id, restaurant_id FROM invoice_submissions
      WHERE status = 'rejected' AND attempts < 10
        AND (next_retry_at IS NULL OR next_retry_at <= now())
      ORDER BY next_retry_at NULLS FIRST, created_at
      LIMIT $1`,
    [limit]
  );
  const results = [];
  for (const row of due.rows) {
    try {
      results.push(
        await runWithTenant(row.restaurant_id, () => processSubmission(row.id, row.restaurant_id))
      );
    } catch (err) {
      results.push({ id: row.id, error: err.message });
    }
  }
  return { processed: results.length, results };
}

async function onboardCsid(req, res) {
  const restaurantId = req.restaurant_id;
  const { environment: env, otp, csr, csid, certificate } = req.body || {};
  const targetEnv = env || zatcaEnvironment();

  if (otp && csr) {
    // A mock deployment must not quietly create a "certificate" that is not
    // signed by ZATCA, and must not call the real gateway either.
    if ((process.env.ZATCA_MODE || "mock") !== "live") {
      return res.status(409).json({
        error: {
          code: "zatca_not_live",
          message: "OTP onboarding needs ZATCA_MODE=live; otherwise store a CSID with the manual form",
        },
      });
    }
    const result = await onboardCompliance({ otp, csr, environment: targetEnv });
    if (result.ok && result.csid) {
      await upsertCsid(restaurantId, targetEnv, result.csid, result.certificate, {
        csidType: "compliance",
        complianceRequestId: result.requestId,
        binarySecurityToken: result.csid,
        issuer: null,
      });
    }
    return res.status(result.ok ? 200 : 502).json({
      onboarding: result,
      ...(result.ok
        ? {}
        : { error: { code: "onboarding_failed", message: result.message || "ZATCA onboarding failed" } }),
      note: result.ok
        ? "Store the returned secret in ZATCA_SECRET (env/secret store). It is not persisted in the database."
        : "Onboarding failed",
    });
  }

  if (csid) {
    await upsertCsid(restaurantId, targetEnv, csid, certificate, {
      csidType: "compliance",
      binarySecurityToken: csid,
    });
    return res.status(200).json({ message: "CSID metadata stored. Secret must be provided via env/secret store." });
  }

  return res.status(400).json({ error: { code: "validation_error", message: "otp+csr or csid is required" } });
}

async function onboardProductionCsid(req, res) {
  const restaurantId = req.restaurant_id;
  const { environment: env, complianceRequestId } = req.body || {};
  const targetEnv = env || zatcaEnvironment();

  const stored = await pool.query(
    "SELECT csid FROM zatca_credentials WHERE restaurant_id = $1 AND environment = $2",
    [restaurantId, targetEnv]
  );
  const complianceCsid = stored.rows[0]?.csid || process.env.ZATCA_CSID;
  if (!complianceCsid) {
    return res.status(400).json({ error: { code: "validation_error", message: "compliance CSID not found; onboard compliance first" } });
  }

  const result = await onboardProduction({
    complianceRequestId: complianceRequestId || req.body?.compliance_request_id,
    csid: complianceCsid,
    secret: process.env.ZATCA_SECRET,
    environment: targetEnv,
  });
  if (result.ok && result.csid) {
    await upsertCsid(restaurantId, targetEnv, result.csid, null, {
      csidType: "production",
      complianceRequestId: complianceRequestId || req.body?.compliance_request_id,
      binarySecurityToken: result.csid,
    });
  }
  return res.status(result.ok ? 200 : 502).json({
    onboarding: result,
    note: result.ok
      ? "Store the returned secret in ZATCA_SECRET (env/secret store). It is not persisted in the database."
      : "Production onboarding failed",
  });
}

/**
 * GET /api/invoices/zatca/status - onboarding state without exposing secrets.
 */
async function zatcaStatus(req, res) {
  const environment = zatcaEnvironment();
  const result = await pool.query(
    `SELECT csid_type, status, expires_at, onboarded_at
       FROM zatca_credentials
      WHERE restaurant_id = $1 AND environment = $2`,
    [req.restaurant_id, environment]
  );
  const row = result.rows[0] || null;
  res.json({
    environment,
    mode: process.env.ZATCA_MODE || "mock",
    configured: Boolean(row),
    credential: row
      ? {
          csid_type: row.csid_type,
          status: row.status,
          expires_at: row.expires_at,
          onboarded_at: row.onboarded_at,
        }
      : null,
    secret_in_environment: Boolean(process.env.ZATCA_SECRET),
    live_ready: isLiveConfigured(null, process.env.ZATCA_SECRET),
  });
}

async function generateCsrEndpoint(req, res) {
  const fields = req.body || {};
  try {
    const generated = generateCsr(fields);
    return res.status(200).json({
      csr: generated.csrPem,
      csrBase64: generated.csrBase64,
      privateKey: generated.privateKeyPem,
      metadata: generated.metadata,
      warning: "Store the private key securely (secret store). It is returned only once.",
    });
  } catch (err) {
    req.log.error({ err }, "csr generation failed");
    return res.status(500).json({
      error: { code: "csr_generation_failed", message: "could not generate the CSR" },
    });
  }
}

async function createCreditNote(req, res) {
  const { id } = req.params;
  const restaurantId = req.restaurant_id;

  const origRes = await pool.query(
    "SELECT * FROM orders WHERE id = $1 AND restaurant_id = $2",
    [id, restaurantId]
  );
  if (origRes.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
  }
  const original = origRes.rows[0];
  if (!original.invoice_number) {
    return res.status(400).json({ error: { code: "not_issued", message: "original invoice not issued" } });
  }

  const itemsRes = await pool.query(
    `SELECT name_snapshot, unit_price, qty, line_discount, line_tax_rate,
            line_tax_amount, line_total, modifier_delta, split_id, sort_order
       FROM order_items WHERE order_id = $1 AND restaurant_id = $2`,
    [id, restaurantId]
  );

  const client = await pool.connect();
  let newId;
  try {
    await client.query("BEGIN");
    // Lock the original and refuse a second note: two concurrent requests used
    // to issue two credit notes for the same invoice.
    await client.query(
      "SELECT id FROM orders WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
      [id, restaurantId]
    );
    const existingNote = await client.query(
      "SELECT id FROM orders WHERE restaurant_id = $1 AND credit_note_of = $2 AND status <> 'cancelled' LIMIT 1",
      [restaurantId, id]
    );
    if (existingNote.rows.length > 0) {
      await client.query("ROLLBACK");
      client.release();
      return res.status(409).json({
        error: { code: "conflict", message: "a credit note already exists for this invoice" },
      });
    }
    const ins = await client.query(
      // The note reverses the whole bill, fees included, and must use the same
      // VAT rule as the original: copying service_charge and the tax snapshot
      // keeps recalc_order_total and the UBL fee lines identical to it.
      `INSERT INTO orders
         (restaurant_id, table_id, customer_id, order_type, delivery_address, delivery_fee,
          service_charge, tax_mode, tax_rate,
          status, payment_status, notes, document_type, credit_note_of, created_by, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'paid','paid',$10,'credit_note',$11,$12,$13)
       RETURNING id`,
      [
        restaurantId,
        original.table_id,
        original.customer_id,
        original.order_type,
        original.delivery_address,
        original.delivery_fee,
        original.service_charge,
        original.tax_mode,
        original.tax_rate,
        original.notes,
        id,
        req.user ? req.user.sub : null,
        original.branch_id || null,
      ]
    );
    newId = ins.rows[0].id;

    for (const it of itemsRes.rows) {
      await client.query(
        `INSERT INTO order_items
           (restaurant_id, order_id, name_snapshot, unit_price, qty, line_discount,
            line_tax_rate, line_tax_amount, line_total, modifier_delta, split_id, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          restaurantId,
          newId,
          it.name_snapshot,
          it.unit_price,
          it.qty,
          it.line_discount,
          it.line_tax_rate,
          it.line_tax_amount,
          it.line_total,
          it.modifier_delta,
          it.split_id,
          it.sort_order,
        ]
      );
    }
    await client.query("SELECT recalc_order_total($1)", [newId]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    client.release();
    return handleError(res, err, req);
  }
  client.release();

  req.params.id = newId;
  await issueInvoice(req, res);
}

module.exports = {
  listReceiptDeliveries,
  issueInvoice,
  getInvoice,
  getQr,
  listInvoices,
  retrySubmission,
  onboardCsid,
  onboardProductionCsid,
  generateCsrEndpoint,
  processDueSubmissions,
  createCreditNote,
  zatcaStatus,
};
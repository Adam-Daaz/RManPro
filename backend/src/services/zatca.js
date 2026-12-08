"use strict";

const crypto = require("node:crypto");
const { create } = require("xmlbuilder2");

const ZATCA_BASE_DEFAULT = "https://gw-fatoora.zatca.gov.sa/e-invoicing";

function zatcaBase() {
  return process.env.ZATCA_BASE_URL || ZATCA_BASE_DEFAULT;
}

// Credentials are normally stored per restaurant in zatca_credentials and
// passed in, so a live deployment must not depend on the environment only.
function isLiveConfigured(csid, secret) {
  return (
    process.env.ZATCA_MODE === "live" &&
    !!(csid || process.env.ZATCA_CSID) &&
    !!(secret || process.env.ZATCA_SECRET)
  );
}

const forge = require("node-forge");

function generateCsr(fields = {}) {
  const {
    commonName = "RMan POS",
    organizationName = "RMan",
    organizationUnitName = "IT",
    organizationIdentifier = process.env.ZATCA_VAT_NUMBER || "300000000000003",
    serialNumber = process.env.ZATCA_SERIAL_NUMBER || "1-RMan|2-POS|3-001",
    countryName = "SA",
    invoiceType = "1100",
    location = "Riyadh",
    industry = "Retail",
  } = fields;

  const keys = forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 });
  const csr = forge.pki.createCertificationRequest();
  csr.publicKey = keys.publicKey;
  csr.setSubject([
    { name: "countryName", value: countryName },
    { name: "organizationName", value: organizationName },
    { name: "organizationalUnitName", value: organizationUnitName },
    { name: "commonName", value: commonName },
    { type: "2.5.4.5", value: serialNumber },
    { type: "2.5.4.97", value: organizationIdentifier },
  ]);
  csr.sign(keys.privateKey, forge.md.sha256.create());
  const csrPem = forge.pki.certificationRequestToPem(csr);
  const privateKeyPem = forge.pki.privateKeyToPem(keys.privateKey);
  return {
    privateKeyPem,
    csrPem,
    csrBase64: Buffer.from(csrPem, "utf8").toString("base64"),
    metadata: { commonName, organizationName, organizationUnitName, organizationIdentifier, serialNumber, countryName, invoiceType, location, industry },
  };
}

function certificateExpiry(binarySecurityToken) {
  if (!binarySecurityToken) return null;
  try {
    const der = Buffer.from(binarySecurityToken, "base64");
    const pem = `-----BEGIN CERTIFICATE-----\n${der
      .toString("base64")
      .match(/.{1,64}/g)
      .join("\n")}\n-----END CERTIFICATE-----\n`;
    const cert = new crypto.X509Certificate(pem);
    return cert.validTo ? new Date(cert.validTo).toISOString() : null;
  } catch (_) {
    return null;
  }
}

function environment() {
  return process.env.ZATCA_ENVIRONMENT || "sandbox";
}

// Phase 2 (e-invoicing) QR carries four more tags after the phase 1 five:
// 6 invoice hash, 7 ECDSA signature, 8 public key, 9 stamp signature. They are
// appended only when supplied, so a phase 1 receipt still decodes as before.
function encodeQrTlv({ sellerName, vatNumber, timestamp, total, tax, invoiceHash, signature, publicKey, stamp }) {
  const fields = [
    tlvField(1, sellerName),
    tlvField(2, vatNumber),
    tlvField(3, timestamp),
    tlvField(4, formatAmount(total)),
    tlvField(5, formatAmount(tax)),
  ];
  if (invoiceHash) fields.push(tlvField(6, invoiceHash));
  if (signature) fields.push(tlvField(7, signature));
  if (publicKey) fields.push(tlvField(8, publicKey));
  if (stamp) fields.push(tlvField(9, stamp));
  return Buffer.concat(fields).toString("base64");
}

function tlvField(tag, value) {
  const val = Buffer.from(String(value ?? ""), "utf8");
  // The TLV length is a single byte (max 255); silently truncating would
  // corrupt every tag after it.
  if (val.length > 255) {
    throw new Error(`QR tag ${tag} is ${val.length} bytes, the TLV limit is 255`);
  }
  const header = Buffer.from([tag, val.length]);
  return Buffer.concat([header, val]);
}

function formatAmount(n) {
  return Number(n || 0).toFixed(2);
}

function hashInvoice(canonical) {
  return crypto.createHash("sha256").update(String(canonical)).digest("hex");
}

function buildInvoiceXml(invoice) {
  const issuedAt =
    invoice.issued_at instanceof Date
      ? invoice.issued_at.toISOString()
      : String(invoice.issued_at || new Date().toISOString());
  const date = issuedAt.slice(0, 10);
  const time = issuedAt.slice(11, 19) || "00:00:00";
  const doc = create({ version: "1.0", encoding: "UTF-8" }).ele(
    "Invoice",
    {
      xmlns: "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2",
      "xmlns:cac": "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2",
      "xmlns:cbc": "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2",
    }
  );

  doc.ele("cbc:ProfileID").txt("reporting:1.0");
  doc.ele("cbc:ID").txt(String(invoice.invoice_number || ""));
  doc.ele("cbc:UUID").txt(String(invoice.invoice_uuid || ""));
  doc.ele("cbc:IssueDate").txt(date);
  doc.ele("cbc:IssueTime").txt(time);
  const typeCode =
    invoice.document_type === "credit_note"
      ? "381"
      : invoice.document_type === "debit_note"
      ? "383"
      : "388";
  doc.ele("cbc:InvoiceTypeCode", { name: invoice.invoice_type || "simplified" }).txt(typeCode);
  doc.ele("cbc:DocumentCurrencyCode").txt("SAR");
  doc.ele("cbc:TaxCurrencyCode").txt("SAR");

  if (invoice.invoice_counter != null) {
    const icv = doc.ele("cac:AdditionalDocumentReference");
    icv.ele("cbc:ID").txt("ICV");
    icv.ele("cbc:UUID").txt(String(invoice.invoice_counter));
  }
  if (invoice.previous_invoice_hash) {
    const pih = doc.ele("cac:AdditionalDocumentReference");
    pih.ele("cbc:ID").txt("PIH");
    const attachment = pih.ele("cac:Attachment");
    attachment
      .ele("cbc:EmbeddedDocumentBinaryObject", { mimeCode: "text/plain" })
      .txt(String(invoice.previous_invoice_hash));
  }
  // A credit/debit note must point at the invoice it adjusts.
  if (invoice.billing_reference && invoice.billing_reference.id) {
    const ref = doc.ele("cac:BillingReference").ele("cac:InvoiceDocumentReference");
    ref.ele("cbc:ID").txt(String(invoice.billing_reference.id));
    if (invoice.billing_reference.uuid) {
      ref.ele("cbc:UUID").txt(String(invoice.billing_reference.uuid));
    }
  }

  const supplier = doc.ele("cac:AccountingSupplierParty").ele("cac:Party");
  supplier.ele("cac:PartyName").ele("cbc:Name").txt(String(invoice.seller?.name || ""));
  if (invoice.seller?.vat_number) {
    const sellerTax = supplier.ele("cac:PartyTaxScheme");
    sellerTax.ele("cbc:CompanyID").txt(String(invoice.seller.vat_number));
    sellerTax.ele("cac:TaxScheme").ele("cbc:ID").txt("VAT");
  }
  if (invoice.seller?.address) {
    supplier.ele("cac:PostalAddress").ele("cbc:StreetName").txt(String(invoice.seller.address));
  }

  const customer = doc.ele("cac:AccountingCustomerParty").ele("cac:Party");
  customer.ele("cac:PartyName").ele("cbc:Name").txt(String(invoice.buyer?.name || "Consumer"));
  if (invoice.buyer?.vat_number) {
    customer.ele("cac:PartyTaxScheme").ele("cbc:CompanyID").txt(String(invoice.buyer.vat_number));
  }

  const totals = invoice.totals || {};
  // UN/EDIFACT 5305 category: S standard-rated, Z zero-rated, E exempt, O out of scope.
  const taxCategoryId = (item) =>
    item.tax_category
      ? String(item.tax_category)
      : Number(item.line_tax_rate || 0) > 0
      ? "S"
      : "Z";
  const taxPercent = (rate) => (Number(rate || 0) * 100).toFixed(2);
  // Net of the lines plus net of the fees; the fee VAT is charged in the lines.
  const taxExclusive = totals.tax_exclusive ?? totals.subtotal ?? 0;
  const monetary = doc.ele("cac:LegalMonetaryTotal");
  monetary.ele("cbc:LineExtensionAmount", { currencyID: "SAR" }).txt(String(taxExclusive));
  monetary.ele("cbc:TaxExclusiveAmount", { currencyID: "SAR" }).txt(String(taxExclusive));
  monetary.ele("cbc:TaxInclusiveAmount", { currencyID: "SAR" }).txt(String(totals.grand_total ?? 0));
  monetary.ele("cbc:PayableAmount", { currencyID: "SAR" }).txt(String(totals.grand_total ?? 0));

  const taxTotal = doc.ele("cac:TaxTotal");
  taxTotal.ele("cbc:TaxAmount", { currencyID: "SAR" }).txt(String(totals.tax_amount ?? 0));

  // ZATCA needs the invoice TaxTotal broken down by VAT category, and each
  // breakdown must reference the VAT tax scheme.
  const categories = new Map();
  for (const item of invoice.items || []) {
    const id = taxCategoryId(item);
    const rate = Number(item.line_tax_rate || 0);
    const entry = categories.get(id) || { taxable: 0, tax: 0, rate: 0 };
    entry.taxable += Number(item.line_total || 0);
    entry.tax += Number(item.line_tax_amount || 0);
    entry.rate = Math.max(entry.rate, rate);
    categories.set(id, entry);
  }
  for (const [id, entry] of categories) {
    const sub = taxTotal.ele("cac:TaxSubtotal");
    sub.ele("cbc:TaxableAmount", { currencyID: "SAR" }).txt(formatAmount(entry.taxable));
    sub.ele("cbc:TaxAmount", { currencyID: "SAR" }).txt(formatAmount(entry.tax));
    const category = sub.ele("cac:TaxCategory");
    category.ele("cbc:ID").txt(id);
    category.ele("cbc:Percent").txt(taxPercent(entry.rate));
    category.ele("cac:TaxScheme").ele("cbc:ID").txt("VAT");
  }

  for (const item of invoice.items || []) {
    const line = doc.ele("cac:InvoiceLine");
    line.ele("cbc:ID").txt(String(item.id || ""));
    line.ele("cbc:InvoicedQuantity", { unitCode: "PCE" }).txt(String(item.qty || 0));
    line.ele("cbc:LineExtensionAmount", { currencyID: "SAR" }).txt(String(item.line_total || 0));
    const lineTax = line.ele("cac:TaxTotal");
    lineTax.ele("cbc:TaxAmount", { currencyID: "SAR" }).txt(
      String(item.line_tax_amount || 0)
    );
    lineTax
      .ele("cbc:RoundingAmount", { currencyID: "SAR" })
      .txt(formatAmount(Number(item.line_total || 0) + Number(item.line_tax_amount || 0)));
    const itemEl = line.ele("cac:Item");
    itemEl.ele("cbc:Name").txt(String(item.name || ""));
    // Every line, fees included, must declare its VAT category and scheme.
    const classified = itemEl.ele("cac:ClassifiedTaxCategory");
    classified.ele("cbc:ID").txt(taxCategoryId(item));
    classified.ele("cbc:Percent").txt(taxPercent(item.line_tax_rate));
    classified.ele("cac:TaxScheme").ele("cbc:ID").txt("VAT");
    const price = line.ele("cac:Price");
    price.ele("cbc:PriceAmount", { currencyID: "SAR" }).txt(String(item.unit_price || 0));
  }

  return doc.end({ prettyPrint: false });
}

async function submitToZatca({ xml, csid, secret, invoiceType }) {
  // Never pretend a live deployment was accepted: a missing credential in live
  // mode is a hard failure, so the invoice stays pending instead of looking
  // cleared to ZATCA.
  if (process.env.ZATCA_MODE === "live" && !isLiveConfigured(csid, secret)) {
    return {
      ok: false,
      status: "rejected",
      code: "MISSING_CREDENTIALS",
      message: "ZATCA_MODE=live requires a CSID and secret",
      zatcaUuid: null,
    };
  }
  if (!isLiveConfigured(csid, secret)) {
    return { ok: true, status: "accepted", code: "MOCK", message: "mock submission", zatcaUuid: null };
  }
  const path =
    invoiceType === "standard"
      ? "/core/invoices/clearance/single"
      : "/core/invoices/reporting/single";
  const url = `${zatcaBase()}${path}`;
  const auth = Buffer.from(`${csid || process.env.ZATCA_CSID}:${secret || process.env.ZATCA_SECRET}`).toString("base64");
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Accept-Version": "V2",
        "Accept-Language": "en",
        "Content-Type": "application/xml",
      },
      body: xml,
    });
    const text = await res.text();
    let parsed = {};
    try {
      parsed = JSON.parse(text);
    } catch (_) {
      parsed = {};
    }
    const ok = res.ok;
    const zatcaStatus = ok
      ? parsed?.clearanceStatus || parsed?.reportingStatus || parsed?.status || "accepted"
      : "rejected";
    return {
      ok,
      httpStatus: res.status,
      status: zatcaStatus,
      code: parsed?.code || String(res.status),
      message: parsed?.message || text.slice(0, 500),
      zatcaUuid: parsed?.uuid || parsed?.zatcaUuid || null,
    };
  } catch (err) {
    return {
      ok: false,
      httpStatus: 0,
      status: "rejected",
      code: "NETWORK_ERROR",
      message: err.message,
      zatcaUuid: null,
    };
  }
}

// The UI and operators have the PEM CSR; the compliance API takes it as
// base64 text of the PEM block (verified against the sandbox).
function csrForApi(csr) {
  const text = String(csr || "").trim();
  if (!text.includes("-----BEGIN")) return text;
  return Buffer.from(text, "utf8").toString("base64");
}

async function onboardCompliance({ otp, csr, environment: env }) {
  const url = `${zatcaBase()}/core/compliance`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      OTP: String(otp || ""),
      "Accept-Version": "V2",
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ csr: csrForApi(csr) }),
  });
  const text = await res.text();
  let parsed = {};
  try {
    parsed = JSON.parse(text);
  } catch (_) {
    parsed = {};
  }
  return {
    ok: res.ok,
    httpStatus: res.status,
    csid: parsed?.binarySecurityToken || parsed?.csid || null,
    secret: parsed?.secret || null,
    requestId: parsed?.requestID || parsed?.requestId || null,
    certificate: parsed?.certificate || null,
    message:
      parsed?.dispositionMessage ||
      (parsed?.errorMessage ? `${parsed.errorCode || "error"}: ${parsed.errorMessage}` : null) ||
      parsed?.message ||
      text.slice(0, 500),
    environment: env || environment(),
  };
}

async function onboardProduction({ complianceRequestId, csid, secret, environment: env }) {
  const url = `${zatcaBase()}/core/production/csids`;
  const auth = Buffer.from(`${csid || process.env.ZATCA_CSID}:${secret || process.env.ZATCA_SECRET}`).toString("base64");
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Accept-Version": "V2",
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ compliance_request_id: complianceRequestId }),
  });
  const text = await res.text();
  let parsed = {};
  try {
    parsed = JSON.parse(text);
  } catch (_) {
    parsed = {};
  }
  return {
    ok: res.ok,
    httpStatus: res.status,
    csid: parsed?.binarySecurityToken || parsed?.csid || null,
    secret: parsed?.secret || null,
    requestId: parsed?.requestID || parsed?.requestId || null,
    message:
      parsed?.dispositionMessage ||
      (parsed?.errorMessage ? `${parsed.errorCode || "error"}: ${parsed.errorMessage}` : null) ||
      parsed?.message ||
      text.slice(0, 500),
    environment: env || environment(),
  };
}

function computeBackoff(attempts) {
  const seconds = Math.min(3600, Math.pow(2, Math.max(1, attempts)) * 30);
  return seconds;
}

function signXml(xml, privateKeyPem) {
  const hash = hashInvoice(xml);
  if (!privateKeyPem) {
    return { xml, hash, signature: null, publicKey: null };
  }
  // ZATCA uses ECDSA (secp256k1) keys; RSA keys are still accepted for local
  // testing. EC keys cannot be signed with "RSA-SHA256".
  const key = crypto.createPrivateKey(privateKeyPem);
  const isEc = key.asymmetricKeyType === "ec";
  const signer = crypto.createSign(isEc ? "SHA256" : "RSA-SHA256");
  signer.update(xml);
  signer.end();
  const signature = signer.sign(key, "base64");
  const publicKey = crypto
    .createPublicKey(key)
    .export({ type: "spki", format: "der" })
    .toString("base64");
  return { xml, hash, signature, publicKey };
}

module.exports = {
  encodeQrTlv,
  hashInvoice,
  isLiveConfigured,
  environment,
  buildInvoiceXml,
  signXml,
  submitToZatca,
  onboardCompliance,
  onboardProduction,
  generateCsr,
  certificateExpiry,
  computeBackoff,
};
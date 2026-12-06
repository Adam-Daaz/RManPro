"use strict";

const crypto = require("node:crypto");
const { create } = require("xmlbuilder2");

const ZATCA_BASE_DEFAULT = "https://gw-fatoora.zatca.gov.sa/e-invoicing";

function zatcaBase() {
  return process.env.ZATCA_BASE_URL || ZATCA_BASE_DEFAULT;
}

function isLiveConfigured() {
  return (
    process.env.ZATCA_MODE === "live" &&
    !!process.env.ZATCA_CSID &&
    !!process.env.ZATCA_SECRET
  );
}

function environment() {
  return process.env.ZATCA_ENVIRONMENT || "sandbox";
}

function encodeQrTlv({ sellerName, vatNumber, timestamp, total, tax }) {
  const tlv = Buffer.concat([
    tlvField(1, sellerName),
    tlvField(2, vatNumber),
    tlvField(3, timestamp),
    tlvField(4, formatAmount(total)),
    tlvField(5, formatAmount(tax)),
  ]);
  return tlv.toString("base64");
}

function tlvField(tag, value) {
  const val = Buffer.from(String(value ?? ""), "utf8");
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
  doc.ele("cbc:InvoiceTypeCode", { name: invoice.invoice_type || "simplified" }).txt(
    invoice.invoice_type === "standard" ? "388" : "388"
  );
  doc.ele("cbc:DocumentCurrencyCode").txt("SAR");
  doc.ele("cbc:TaxCurrencyCode").txt("SAR");

  const supplier = doc.ele("cac:AccountingSupplierParty").ele("cac:Party");
  supplier.ele("cac:PartyName").ele("cbc:Name").txt(String(invoice.seller?.name || ""));
  if (invoice.seller?.vat_number) {
    supplier.ele("cac:PartyTaxScheme").ele("cbc:CompanyID").txt(String(invoice.seller.vat_number));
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
  const monetary = doc.ele("cac:LegalMonetaryTotal");
  monetary.ele("cbc:LineExtensionAmount", { currencyID: "SAR" }).txt(String(totals.subtotal ?? 0));
  monetary.ele("cbc:TaxExclusiveAmount", { currencyID: "SAR" }).txt(String(totals.subtotal ?? 0));
  monetary.ele("cbc:TaxInclusiveAmount", { currencyID: "SAR" }).txt(String(totals.grand_total ?? 0));
  monetary.ele("cbc:PayableAmount", { currencyID: "SAR" }).txt(String(totals.grand_total ?? 0));

  const taxTotal = doc.ele("cac:TaxTotal");
  taxTotal.ele("cbc:TaxAmount", { currencyID: "SAR" }).txt(String(totals.tax_amount ?? 0));

  for (const item of invoice.items || []) {
    const line = doc.ele("cac:InvoiceLine");
    line.ele("cbc:ID").txt(String(item.id || ""));
    line.ele("cbc:InvoicedQuantity", { unitCode: "PCE" }).txt(String(item.qty || 0));
    line.ele("cbc:LineExtensionAmount", { currencyID: "SAR" }).txt(String(item.line_total || 0));
    line.ele("cac:TaxTotal").ele("cbc:TaxAmount", { currencyID: "SAR" }).txt(
      String(item.line_tax_amount || 0)
    );
    const itemEl = line.ele("cac:Item");
    itemEl.ele("cbc:Name").txt(String(item.name || ""));
    const price = line.ele("cac:Price");
    price.ele("cbc:PriceAmount", { currencyID: "SAR" }).txt(String(item.unit_price || 0));
  }

  return doc.end({ prettyPrint: false });
}

function signXml(xml, privateKeyPem) {
  const hash = hashInvoice(xml);
  if (!privateKeyPem) {
    return { xml, hash, signature: null };
  }
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(xml);
  signer.end();
  const signature = signer.sign(privateKeyPem, "base64");
  return { xml, hash, signature };
}

async function submitToZatca({ xml, csid, secret, invoiceType }) {
  if (!isLiveConfigured()) {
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

async function onboardCompliance({ otp, csr, environment: env }) {
  const url = `${zatcaBase()}/developer-portal/compliance?OTP=${encodeURIComponent(otp)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "text/plain", Accept: "application/json" },
    body: csr,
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
    certificate: parsed?.certificate || null,
    message: parsed?.message || text.slice(0, 500),
    environment: env || environment(),
  };
}

function computeBackoff(attempts) {
  const seconds = Math.min(3600, Math.pow(2, Math.max(1, attempts)) * 30);
  return seconds;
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
  computeBackoff,
};
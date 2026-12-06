"use strict";

const crypto = require("node:crypto");

/**
 * Encode a ZATCA simplified-invoice QR payload (5 tags) as base64 TLV.
 * Tags: 1 seller name, 2 VAT number, 3 timestamp, 4 total, 5 VAT amount.
 */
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

module.exports = { encodeQrTlv, hashInvoice };
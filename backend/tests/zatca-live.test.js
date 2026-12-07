"use strict";

/**
 * The live ZATCA path (ZATCA_MODE=live) against a local HTTP stub instead of a
 * jest spy: the URL, the Basic auth header, the XML body and the response
 * parsing are all exercised for real. This does not replace a sandbox run with
 * ZATCA's credentials — it covers everything up to the network boundary.
 */

const http = require("node:http");
const { submitToZatca, buildInvoiceXml } = require("../src/services/zatca");

const ENV_KEYS = ["ZATCA_MODE", "ZATCA_CSID", "ZATCA_SECRET", "ZATCA_BASE_URL", "ZATCA_ENVIRONMENT"];
const savedEnv = {};
let server;
let baseUrl;
let requests = [];
let responder = () => ({ status: 200, json: {} });

const xml = buildInvoiceXml({
  invoice_number: "INV-TEST-1",
  invoice_uuid: "11111111-1111-4111-8111-111111111111",
  issued_at: "2026-12-07T10:00:00.000Z",
  invoice_counter: 7,
  invoice_type: "simplified",
  seller: { name: "RMan", vat_number: "300000000000003" },
  totals: { subtotal: 100, tax_amount: 15, grand_total: 115 },
  items: [{ id: "line-1", name: "Tea", qty: 1, unit_price: 100, line_total: 100, line_tax_amount: 15 }],
});

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      requests.push({ url: req.url, method: req.method, headers: req.headers, body });
      const reply = responder(req, body);
      res.writeHead(reply.status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(reply.json));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  process.env.ZATCA_MODE = "live";
  process.env.ZATCA_CSID = "csid-123";
  process.env.ZATCA_SECRET = "secret-456";
  process.env.ZATCA_BASE_URL = baseUrl;
});

afterAll(async () => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  requests = [];
});

describe("ZATCA live submission", () => {
  it("builds XML that carries the invoiced net, VAT and total", () => {
    expect(xml).toContain("INV-TEST-1");
    expect(xml).toContain("11111111-1111-4111-8111-111111111111");
    expect(xml).toContain("<cbc:TaxAmount");
    expect(xml).toContain(">15<");
    expect(xml).toContain(">115<");
  });

  it("reports a simplified invoice and returns its status and uuid", async () => {
    responder = () => ({ status: 200, json: { reportingStatus: "REPORTED", uuid: "zatca-uuid-1" } });

    const result = await submitToZatca({ xml, invoiceType: "simplified" });

    expect(result).toMatchObject({
      ok: true,
      httpStatus: 200,
      status: "REPORTED",
      zatcaUuid: "zatca-uuid-1",
    });
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe("/core/invoices/reporting/single");
    expect(requests[0].method).toBe("POST");
    expect(requests[0].headers.authorization).toBe(
      `Basic ${Buffer.from("csid-123:secret-456").toString("base64")}`
    );
    expect(requests[0].headers["content-type"]).toBe("application/xml");
    expect(requests[0].body).toContain("INV-TEST-1");
  });

  it("clears a standard invoice instead of reporting it", async () => {
    responder = () => ({ status: 200, json: { clearanceStatus: "CLEARED" } });

    const result = await submitToZatca({ xml, invoiceType: "standard" });

    expect(result.ok).toBe(true);
    expect(result.status).toBe("CLEARED");
    expect(requests[0].url).toBe("/core/invoices/clearance/single");
  });

  it("returns the rejection code and message from ZATCA", async () => {
    responder = () => ({
      status: 400,
      json: { code: "BR-KSA-01", message: "invalid invoice" },
    });

    const result = await submitToZatca({ xml, invoiceType: "simplified" });

    expect(result).toMatchObject({
      ok: false,
      httpStatus: 400,
      status: "rejected",
      code: "BR-KSA-01",
      message: "invalid invoice",
    });
  });

  it("reports a network failure instead of throwing", async () => {
    process.env.ZATCA_BASE_URL = "http://127.0.0.1:9";
    try {
      const result = await submitToZatca({ xml, invoiceType: "simplified" });
      expect(result.ok).toBe(false);
      expect(result.code).toBe("NETWORK_ERROR");
      expect(result.httpStatus).toBe(0);
    } finally {
      process.env.ZATCA_BASE_URL = baseUrl;
    }
  });
});

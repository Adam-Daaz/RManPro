"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let token;
let tableId;
let menuItemId;

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;
  const t = await pool.query("SELECT id FROM tables WHERE id = 'e0000000-0000-0000-0000-000000000001'");
  tableId = t.rows[0].id;
  const m = await pool.query("SELECT id FROM menu_items WHERE id = 'c0000000-0000-0000-0000-000000000001'");
  menuItemId = m.rows[0].id;
});

afterAll(async () => {
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

// Delivery happens after issuance on a setImmediate, so poll for its row.
async function waitForDelivery(orderId, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await pool.query(
      "SELECT * FROM receipt_deliveries WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1",
      [orderId]
    );
    if (res.rows.length > 0) return res.rows[0];
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return null;
}

async function createOrder() {
  const res = await request(app)
    .post("/api/orders")
    .set(auth())
    .send({ table_id: tableId, items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 10 }] });
  return res.body.order.id;
}

describe("invoices", () => {
  it("returns 404 before issuance", async () => {
    const id = await createOrder();
    const res = await request(app).get(`/api/orders/${id}/invoice`).set(auth());
    expect(res.status).toBe(404);
  });

  it("issues an invoice idempotently", async () => {
    const id = await createOrder();
    const first = await request(app).post(`/api/orders/${id}/invoice/issue`).set(auth());
    expect(first.status).toBe(201);
    expect(first.body.invoice.invoice_number).toBeTruthy();
    expect(first.body.invoice.qr_payload).toBeTruthy();
    const num = first.body.invoice.invoice_number;

    const second = await request(app).post(`/api/orders/${id}/invoice/issue`).set(auth());
    expect([200, 201]).toContain(second.status);
    expect(second.body.invoice.invoice_number).toBe(num);

    const get = await request(app).get(`/api/orders/${id}/invoice`).set(auth());
    expect(get.status).toBe(200);
    expect(get.body.invoice.invoice_number).toBe(num);
  });

  it("returns QR by invoice submission", async () => {
    const id = await createOrder();
    await request(app).post(`/api/orders/${id}/invoice/issue`).set(auth());
    const sub = await pool.query(
      "SELECT id FROM invoice_submissions WHERE order_id = $1 LIMIT 1",
      [id]
    );
    const qrRes = await request(app).get(`/api/invoices/${sub.rows[0].id}/qr`).set(auth());
    expect(qrRes.status).toBe(200);
    expect(qrRes.body.qr).toBeTruthy();
  });

  it("lists submissions and retries", async () => {
    const id = await createOrder();
    await request(app).post(`/api/orders/${id}/invoice/issue`).set(auth());
    const list = await request(app).get("/api/invoices").set(auth());
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body.invoices)).toBe(true);
    expect(list.body.invoices.length).toBeGreaterThanOrEqual(1);

    const sub = list.body.invoices.find((s) => s.order_id === id);
    const retry = await request(app).post(`/api/invoices/${sub.id}/retry`).set(auth());
    expect(retry.status).toBe(200);
    expect(retry.body.submission.status).toBe("accepted");
    expect(retry.body.submission.attempts).toBeGreaterThanOrEqual(1);
  });

  it("lists delivery attempts for an invoice", async () => {
    const spy = jest.spyOn(console, "log").mockImplementation(() => {});
    const id = await createOrder();
    await request(app).post(`/api/orders/${id}/invoice/issue`).set(auth());
    const delivery = await waitForDelivery(id);
    spy.mockRestore();
    expect(delivery).toBeTruthy();

    const submission = await pool.query(
      "SELECT id FROM invoice_submissions WHERE order_id = $1 AND phase = 'generation'",
      [id]
    );
    const res = await request(app)
      .get(`/api/invoices/${submission.rows[0].id}/deliveries`)
      .set(auth());
    expect(res.status).toBe(200);
    expect(res.body.deliveries.length).toBeGreaterThanOrEqual(1);
    expect(res.body.deliveries[0].order_id).toBe(id);

    const missing = await request(app)
      .get("/api/invoices/00000000-0000-0000-0000-0000000000ff/deliveries")
      .set(auth());
    expect(missing.status).toBe(404);
  });

  it("requires auth", async () => {
    const res = await request(app).get("/api/invoices");
    expect(res.status).toBe(401);
  });

  it("generates a CSR", async () => {
    const res = await request(app)
      .post("/api/invoices/zatca/csr")
      .set(auth())
      .send({ commonName: "Test Unit" });
    expect(res.status).toBe(200);
    expect(res.body.csr).toContain("CERTIFICATE REQUEST");
    expect(res.body.privateKey).toContain("PRIVATE KEY");
  });

  it("chains invoice hashes and counters", async () => {
    const id1 = await createOrder();
    await request(app).post(`/api/orders/${id1}/invoice/issue`).set(auth());
    const first = await pool.query(
      "SELECT invoice_counter, invoice_hash FROM orders WHERE id = $1",
      [id1]
    );
    expect(first.rows[0].invoice_counter).toBeGreaterThan(0);

    const id2 = await createOrder();
    await request(app).post(`/api/orders/${id2}/invoice/issue`).set(auth());
    const second = await pool.query(
      "SELECT invoice_counter, previous_invoice_hash FROM orders WHERE id = $1",
      [id2]
    );
    expect(second.rows[0].invoice_counter).toBeGreaterThan(first.rows[0].invoice_counter);
    expect(second.rows[0].previous_invoice_hash).toBe(first.rows[0].invoice_hash);
  });


  it("delivers an e-receipt asynchronously on issue", async () => {
    const spy = jest.spyOn(console, "log").mockImplementation(() => {});
    const id = await createOrder();
    const res = await request(app).post(`/api/orders/${id}/invoice/issue`).set(auth());
    expect(res.status).toBe(201);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const logged = spy.mock.calls.some((c) => String(c[0]).includes("e-receipt"));
    spy.mockRestore();
    expect(logged).toBe(true);

    // The console provider still leaves an auditable delivery row.
    const delivery = await waitForDelivery(id);
    expect(delivery).toBeTruthy();
    expect(delivery.provider).toBe("console");
    expect(delivery.status).toBe("mocked");
    expect(delivery.invoice_number).toBe(res.body.invoice.invoice_number);
    expect(delivery.sent_at).toBeNull();
  });

  it("uses the webhook provider when configured", async () => {
    const prevProvider = process.env.RECEIPT_PROVIDER;
    const prevUrl = process.env.RECEIPT_WEBHOOK_URL;
    process.env.RECEIPT_PROVIDER = "webhook";
    process.env.RECEIPT_WEBHOOK_URL = "http://127.0.0.1:9999/receipt";
    const fetchSpy = jest.spyOn(global, "fetch").mockResolvedValue({ ok: true, status: 200 });
    try {
      const id = await createOrder();
      const res = await request(app).post(`/api/orders/${id}/invoice/issue`).set(auth());
      expect(res.status).toBe(201);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(fetchSpy).toHaveBeenCalled();
      const call = fetchSpy.mock.calls[0];
      expect(call[0]).toBe("http://127.0.0.1:9999/receipt");
      const body = JSON.parse(call[1].body);
      expect(body.invoice_number).toBe(res.body.invoice.invoice_number);
      expect(body.order_id).toBe(id);

      const delivery = await waitForDelivery(id);
      expect(delivery).toBeTruthy();
      expect(delivery.provider).toBe("webhook");
      expect(delivery.status).toBe("sent");
      expect(delivery.sent_at).not.toBeNull();
    } finally {
      fetchSpy.mockRestore();
      if (prevProvider === undefined) delete process.env.RECEIPT_PROVIDER;
      else process.env.RECEIPT_PROVIDER = prevProvider;
      if (prevUrl === undefined) delete process.env.RECEIPT_WEBHOOK_URL;
      else process.env.RECEIPT_WEBHOOK_URL = prevUrl;
    }
  });

  it("does not block issuance when the webhook fails", async () => {
    const prevProvider = process.env.RECEIPT_PROVIDER;
    const prevUrl = process.env.RECEIPT_WEBHOOK_URL;
    process.env.RECEIPT_PROVIDER = "webhook";
    process.env.RECEIPT_WEBHOOK_URL = "http://127.0.0.1:9999/receipt";
    const fetchSpy = jest.spyOn(global, "fetch").mockRejectedValue(new Error("boom"));
    const errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      const id = await createOrder();
      const res = await request(app).post(`/api/orders/${id}/invoice/issue`).set(auth());
      expect(res.status).toBe(201);
      expect(fetchSpy).toHaveBeenCalled();

      // Failure is recorded, not swallowed: the manager can see the customer
      // did not receive a receipt and why.
      const delivery = await waitForDelivery(id);
      expect(delivery).toBeTruthy();
      expect(delivery.provider).toBe("webhook");
      expect(delivery.status).toBe("failed");
      expect(delivery.last_error).toContain("boom");
    } finally {
      fetchSpy.mockRestore();
      errSpy.mockRestore();
      if (prevProvider === undefined) delete process.env.RECEIPT_PROVIDER;
      else process.env.RECEIPT_PROVIDER = prevProvider;
      if (prevUrl === undefined) delete process.env.RECEIPT_WEBHOOK_URL;
      else process.env.RECEIPT_WEBHOOK_URL = prevUrl;
    }
  });

  it("falls back to console when webhook provider has no URL", async () => {
    const prevProvider = process.env.RECEIPT_PROVIDER;
    const prevUrl = process.env.RECEIPT_WEBHOOK_URL;
    process.env.RECEIPT_PROVIDER = "webhook";
    delete process.env.RECEIPT_WEBHOOK_URL;
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const id = await createOrder();
      const res = await request(app).post(`/api/orders/${id}/invoice/issue`).set(auth());
      expect(res.status).toBe(201);
      await new Promise((resolve) => setTimeout(resolve, 100));
      const logged = logSpy.mock.calls.some((c) => String(c[0]).includes("e-receipt"));
      expect(logged).toBe(true);

      // The fallback is recorded as a console delivery, not as webhook.
      const delivery = await waitForDelivery(id);
      expect(delivery).toBeTruthy();
      expect(delivery.provider).toBe("console");
      expect(delivery.status).toBe("mocked");
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
      if (prevProvider === undefined) delete process.env.RECEIPT_PROVIDER;
      else process.env.RECEIPT_PROVIDER = prevProvider;
      if (prevUrl === undefined) delete process.env.RECEIPT_WEBHOOK_URL;
      else process.env.RECEIPT_WEBHOOK_URL = prevUrl;
    }
  });

});

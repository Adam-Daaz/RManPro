"use strict";

const request = require("supertest");
const app = require("../src/app");
const { pool } = require("../src/db/pool");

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
  const t = await pool.query("SELECT id FROM tables ORDER BY id LIMIT 1");
  tableId = t.rows[0].id;
  const m = await pool.query("SELECT id FROM menu_items ORDER BY id LIMIT 1");
  menuItemId = m.rows[0].id;
});

afterAll(async () => {
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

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

  it("requires auth", async () => {
    const res = await request(app).get("/api/invoices");
    expect(res.status).toBe(401);
  });
});
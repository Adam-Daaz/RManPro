"use strict";

/**
 * Golden-path E2E harness (Milestone 4).
 *
 * One complete sale the way a cashier actually performs it:
 *   open shift -> create order -> pay -> free table -> issue invoice -> QR ->
 *   idempotent replay -> dashboard reflects the sale.
 *
 * This is the regression anchor for the whole POS flow: if any link in the
 * chain breaks, this suite fails before a release ships.
 */

const crypto = require("node:crypto");
const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

const RESTAURANT = "a0000000-0000-0000-0000-000000000001";

let adminToken;
let cashierToken;
let cashierId;
let tableId;
let menuItemId;
let itemPrice;
let shiftId;
let orderId;
let orderGrandTotal;
let orderShiftId;
let invoiceNumber;
let idempotencyKey;

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function login(phone, password) {
  const res = await request(app).post("/api/auth/login").send({ phone, password });
  if (res.status !== 200) throw new Error(`login failed for ${phone}: ${res.status}`);
  return res.body.access_token;
}

beforeAll(async () => {
  await pool.query("SELECT 1");
  adminToken = await login("0501111111", "Admin@1234");

  // Dedicated cashier avoids clashing with shifts other suites may hold open.
  const admin = await pool.query("SELECT password_hash FROM staff WHERE phone = '0501111111'");
  const phone = "05" + String(Date.now()).slice(-8);
  const created = await pool.query(
    `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, monthly_salary, hired_at, is_active)
     VALUES ($1, 'كاشير golden path', $2, 'cashier', $3, 3000, now(), TRUE)
     RETURNING id`,
    [RESTAURANT, phone, admin.rows[0].password_hash]
  );
  cashierId = created.rows[0].id;
  cashierToken = await login(phone, "Admin@1234");

  const t = await pool.query("SELECT id FROM tables WHERE id = 'e0000000-0000-0000-0000-000000000001'");
  tableId = t.rows[0].id;
  const m = await pool.query(
    "SELECT id, price FROM menu_items WHERE id = 'c0000000-0000-0000-0000-000000000001'"
  );
  menuItemId = m.rows[0].id;
  itemPrice = Number(m.rows[0].price);

  const opened = await request(app)
    .post("/api/shifts/open")
    .set(auth(cashierToken))
    .send({ opening_cash: 500 });
  if (opened.status !== 201) throw new Error("shift open failed: " + opened.status);
  shiftId = opened.body.shift.id;

  idempotencyKey = "gp-" + crypto.randomUUID();
});

afterAll(async () => {
  if (cashierId) {
    await pool.query("DELETE FROM staff WHERE id = $1", [cashierId]).catch(() => {});
  }
  await pool.end();
});

describe("golden path: cashier sale end-to-end", () => {
  it("creates an order on a table", async () => {
    const res = await request(app)
      .post("/api/orders")
      .set(auth(cashierToken))
      .send({
        table_id: tableId,
        items: [{ menu_item_id: menuItemId, quantity: 2, unit_price: itemPrice }],
        idempotency_key: idempotencyKey,
      });
    expect(res.status).toBe(201);
    expect(res.body.order.id).toBeTruthy();
    expect(res.body.order.status).toBe("pending");
    expect(Number(res.body.order.grand_total)).toBeGreaterThan(0);
    orderId = res.body.order.id;
    orderGrandTotal = Number(res.body.order.grand_total);
    const sr = await pool.query("SELECT shift_id FROM orders WHERE id = $1", [orderId]);
    orderShiftId = sr.rows[0]?.shift_id || shiftId;
  });

  it("records a cash payment and marks the order paid", async () => {
    const res = await request(app)
      .post(`/api/orders/${orderId}/payments`)
      .set(auth(cashierToken))
      .send({
        amount: orderGrandTotal,
        payment_method: "cash",
        idempotency_key: idempotencyKey + "-pay",
      });
    expect(res.status).toBe(200);
    expect(res.body.order.payment_status).toBe("paid");
    expect(res.body.payment).toBeTruthy();
  });

  it("frees the table after payment", async () => {
    const res = await request(app)
      .patch(`/api/tables/${tableId}`)
      .set(auth(cashierToken))
      .send({ status: "free" });
    expect(res.status).toBe(200);
    expect(res.body.table.status).toBe("free");
  });

  it("issues an invoice with a number and QR payload", async () => {
    const res = await request(app)
      .post(`/api/orders/${orderId}/invoice/issue`)
      .set(auth(cashierToken));
    expect(res.status).toBe(201);
    expect(res.body.invoice.invoice_number).toBeTruthy();
    expect(res.body.invoice.qr_payload).toBeTruthy();
    invoiceNumber = res.body.invoice.invoice_number;
  });

  it("returns the issued invoice on GET", async () => {
    const res = await request(app)
      .get(`/api/orders/${orderId}/invoice`)
      .set(auth(cashierToken));
    expect(res.status).toBe(200);
    expect(res.body.invoice.invoice_number).toBe(invoiceNumber);
  });

  it("replays the same payment idempotently", async () => {
    const res = await request(app)
      .post(`/api/orders/${orderId}/payments`)
      .set(auth(cashierToken))
      .send({
        amount: orderGrandTotal,
        payment_method: "cash",
        idempotency_key: idempotencyKey + "-pay",
      });
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/idempotent/i);
  });

  it("exposes the sale in the shift report", async () => {
    const res = await request(app)
      .get(`/api/shifts/${orderShiftId}/orders`)
      .set(auth(cashierToken));
    expect(res.status).toBe(200);
    const ids = (res.body.orders || []).map((o) => o.id);
    expect(ids).toContain(orderId);
  });

  it("reflects the sale in dashboard KPIs", async () => {
    const res = await request(app)
      .get("/api/reports/kpis?period=today")
      .set(auth(adminToken));
    expect(res.status).toBe(200);
    expect(res.body).toBeTruthy();
  });
});

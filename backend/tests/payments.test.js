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

async function createOrder() {
  const res = await request(app)
    .post("/api/orders")
    .set(auth())
    .send({ table_id: tableId, items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 10 }] });
  return res.body.order.id;
}

describe("payments", () => {
  it("adds a payment", async () => {
    const id = await createOrder();
    await request(app).patch(`/api/orders/${id}/status`).set(auth()).send({ status: "confirmed" });
    await request(app).patch(`/api/orders/${id}/status`).set(auth()).send({ status: "preparing" });

    const res = await request(app)
      .post(`/api/orders/${id}/payments`)
      .set(auth())
      .send({ amount: 5, payment_method: "cash" });
    expect(res.status).toBe(200);
    expect(res.body.payment.id).toBeTruthy();

    const list = await request(app).get(`/api/orders/${id}/payments`).set(auth());
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body.payments)).toBe(true);
    expect(list.body.payments.length).toBeGreaterThanOrEqual(1);
  });

  it("idempotent payment with key", async () => {
    const id = await createOrder();
    await request(app).patch(`/api/orders/${id}/status`).set(auth()).send({ status: "confirmed" });
    await request(app).patch(`/api/orders/${id}/status`).set(auth()).send({ status: "preparing" });

    const key = "idem-" + Date.now();
    const r1 = await request(app)
      .post(`/api/orders/${id}/payments`)
      .set(auth())
      .send({ amount: 3, payment_method: "cash", idempotency_key: key });
    const r2 = await request(app)
      .post(`/api/orders/${id}/payments`)
      .set(auth())
      .send({ amount: 3, payment_method: "cash", idempotency_key: key });
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r2.body.message).toMatch(/idempotent/i);
  });

  it("creates and approves a refund", async () => {
    const id = await createOrder();
    await request(app).patch(`/api/orders/${id}/status`).set(auth()).send({ status: "confirmed" });
    await request(app).patch(`/api/orders/${id}/status`).set(auth()).send({ status: "preparing" });
    await request(app).post(`/api/orders/${id}/payments`).set(auth()).send({ amount: 10, payment_method: "cash" });

    const refund = await request(app)
      .post(`/api/orders/${id}/refund`)
      .set(auth())
      .send({ amount: 2, reason: "test" });
    expect(refund.status).toBe(201);
    const refundId = refund.body.refund.id;

    const approve = await request(app)
      .patch(`/api/refunds/${refundId}/approve`)
      .set(auth())
      .send({ approved: true });
    expect(approve.status).toBe(200);
    expect(approve.body.refund.status).toBe("approved");
  });
});
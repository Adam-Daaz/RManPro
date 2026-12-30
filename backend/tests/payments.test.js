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
    // The replay must not book the money twice: same payment, one row, 3.00.
    expect(r2.body.payment.id).toBe(r1.body.payment.id);
    const rows = await pool.query(
      "SELECT COUNT(*)::int AS c, COALESCE(SUM(amount), 0) AS total FROM payments WHERE order_id = $1",
      [id]
    );
    expect(rows.rows[0].c).toBe(1);
    expect(Number(rows.rows[0].total)).toBe(3);
    const order = await pool.query("SELECT payment_status FROM orders WHERE id = $1", [id]);
    expect(order.rows[0].payment_status).toBe("partial");
  });

  it("takes partial payments down to the last halala and refuses an overpayment", async () => {
    const id = await createOrder(); // 10.00
    await request(app).patch(`/api/orders/${id}/status`).set(auth()).send({ status: "confirmed" });
    await request(app).patch(`/api/orders/${id}/status`).set(auth()).send({ status: "preparing" });

    const p1 = await request(app)
      .post(`/api/orders/${id}/payments`)
      .set(auth())
      .send({ amount: 4, payment_method: "cash" });
    expect(p1.status).toBe(200);
    expect(p1.body.order.payment_status).toBe("partial");

    const p2 = await request(app)
      .post(`/api/orders/${id}/payments`)
      .set(auth())
      .send({ amount: 5.99, payment_method: "card" });
    expect(p2.status).toBe(200);
    expect(p2.body.order.payment_status).toBe("partial");

    // One halala over the remaining 0.01 is refused and books nothing.
    const over = await request(app)
      .post(`/api/orders/${id}/payments`)
      .set(auth())
      .send({ amount: 0.02, payment_method: "cash" });
    expect(over.status).toBe(400);
    expect(over.body.error.code).toBe("overpayment");
    expect(over.body.error.remaining).toBeCloseTo(0.01, 5);

    const p3 = await request(app)
      .post(`/api/orders/${id}/payments`)
      .set(auth())
      .send({ amount: 0.01, payment_method: "cash" });
    expect(p3.status).toBe(200);
    expect(p3.body.order.payment_status).toBe("paid");

    const rows = await pool.query(
      "SELECT COUNT(*)::int AS c, COALESCE(SUM(amount), 0) AS total FROM payments WHERE order_id = $1",
      [id]
    );
    expect(rows.rows[0].c).toBe(3);
    expect(Number(rows.rows[0].total)).toBe(10);
  });

  it("splits one bill across two payment methods and marks it paid", async () => {
    const id = await createOrder(); // 10.00
    await request(app).patch(`/api/orders/${id}/status`).set(auth()).send({ status: "confirmed" });
    await request(app).patch(`/api/orders/${id}/status`).set(auth()).send({ status: "preparing" });

    const cash = await request(app)
      .post(`/api/orders/${id}/payments`)
      .set(auth())
      .send({ amount: 3, payment_method: "cash" });
    expect(cash.status).toBe(200);
    const card = await request(app)
      .post(`/api/orders/${id}/payments`)
      .set(auth())
      .send({ amount: 7, payment_method: "card" });
    expect(card.status).toBe(200);
    expect(card.body.order.payment_status).toBe("paid");

    const list = await request(app).get(`/api/orders/${id}/payments`).set(auth());
    const byMethod = {};
    for (const p of list.body.payments.filter((row) => row.status === "captured")) {
      byMethod[p.method] = Number(p.amount);
    }
    expect(byMethod.cash).toBe(3);
    expect(byMethod.card).toBe(7);
    const total = Object.values(byMethod).reduce((a, b) => a + b, 0);
    expect(total).toBe(Number(card.body.order.grand_total));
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
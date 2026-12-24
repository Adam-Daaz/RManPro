"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let token;
let menuItemId;

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;

  const m = await pool.query("SELECT id FROM menu_items WHERE id = 'c0000000-0000-0000-0000-000000000001'");
  menuItemId = m.rows[0].id;

  const cur = await request(app).get("/api/shifts/current").set({ Authorization: `Bearer ${token}` });
  if (!cur.body || !cur.body.shift) {
    await request(app).post("/api/shifts/open").set({ Authorization: `Bearer ${token}` }).send({ opening_cash: 100 });
  }
});

afterAll(async () => {
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

describe("e2e smoke", () => {
  it("creates, locks, pays, and audits an order", async () => {
    const create = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({
        order_type: "takeaway",
        items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 10 }],
      });
    expect(create.status).toBe(201);
    const orderId = create.body.order.id;

    const lock = await request(app).post(`/api/orders/${orderId}/lock`).set(auth());
    expect(lock.status).toBe(200);
    const unlock = await request(app).delete(`/api/orders/${orderId}/lock`).set(auth());
    expect(unlock.status).toBe(200);

    const status = await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set(auth())
      .send({ status: "confirmed", source: "pos" });
    expect(status.status).toBe(200);

    const pay = await request(app)
      .post(`/api/orders/${orderId}/payments`)
      .set(auth())
      .send({ amount: Number(create.body.order.grand_total), payment_method: "cash" });
    expect(pay.status).toBe(200);
    expect(pay.body.order.payment_status).toBe("paid");

    const list = await request(app).get("/api/orders").set(auth());
    expect(list.status).toBe(200);
    const found = list.body.orders.find((o) => o.id === orderId);
    expect(found).toBeTruthy();
    expect(found.payment_status).toBe("paid");

    const audit = await request(app).get("/api/audit?action=payment.captured").set(auth());
    expect(audit.status).toBe(200);
    expect(Array.isArray(audit.body.entries)).toBe(true);
  });
});

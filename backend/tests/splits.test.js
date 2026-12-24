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

describe("splits", () => {
  it("creates an amount split", async () => {
    const orderRes = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({ table_id: tableId, items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 10 }] });
    const orderId = orderRes.body.order.id;

    const res = await request(app)
      .post(`/api/orders/${orderId}/splits`)
      .set(auth())
      .send({ label: "Split A", type: "amount", amount_or_item_ids: { amounts: [5] } });
    expect(res.status).toBe(200);
    expect(res.body.split.id).toBeTruthy();
    expect(res.body.split.status).toBe("open");
  });

  it("lists splits", async () => {
    const orderRes = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({ table_id: tableId, items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 10 }] });
    const orderId = orderRes.body.order.id;
    await request(app).post(`/api/orders/${orderId}/splits`).set(auth()).send({ label: "S", type: "amount", amount_or_item_ids: { amounts: [5] } });

    const res = await request(app).get(`/api/orders/${orderId}/splits`).set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.splits)).toBe(true);
  });

  it("pays and cancels a split", async () => {
    const orderRes = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({ table_id: tableId, items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 10 }] });
    const orderId = orderRes.body.order.id;

    const splitRes = await request(app)
      .post(`/api/orders/${orderId}/splits`)
      .set(auth())
      .send({ label: "PaySplit", type: "amount", amount_or_item_ids: { amounts: [5] } });
    const splitId = splitRes.body.split.id;

    const pay = await request(app)
      .post(`/api/orders/${orderId}/splits/${splitId}/pay`)
      .set(auth())
      .send({ amount: 5, payment_method: "cash" });
    expect(pay.status).toBe(200);
    expect(pay.body.split.status).toBe("paid");

    // cancel should fail on paid split
    const cancel = await request(app)
      .delete(`/api/orders/${orderId}/splits/${splitId}`)
      .set(auth());
    expect(cancel.status).toBe(409);
  });
});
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

  const t = await pool.query("SELECT id FROM tables WHERE id = 'e0000000-0000-0000-0000-000000000001'");
  tableId = t.rows[0].id;
  const m = await pool.query("SELECT id FROM menu_items WHERE id = 'c0000000-0000-0000-0000-000000000001'");
  menuItemId = m.rows[0].id;
});

afterAll(async () => {
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

describe("orders", () => {
  it("creates an order", async () => {
    const res = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({
        table_id: tableId,
        items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 10 }],
      });
    expect(res.status).toBe(201);
    expect(res.body.order.id).toBeTruthy();
    expect(res.body.order.status).toBe("pending");
  });

  it("rejects empty items", async () => {
    const res = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({ table_id: tableId, items: [] });
    expect(res.status).toBe(400);
  });

  it("status transition pending -> confirmed", async () => {
    const create = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({
        table_id: tableId,
        items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 10 }],
      });
    const id = create.body.order.id;

    const res = await request(app)
      .patch(`/api/orders/${id}/status`)
      .set(auth())
      .send({ status: "confirmed" });
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe("confirmed");

    const hist = await request(app)
      .get(`/api/orders/${id}/status-history`)
      .set(auth());
    expect(hist.status).toBe(200);
    expect(Array.isArray(hist.body.history)).toBe(true);
    expect(hist.body.history.length).toBeGreaterThanOrEqual(1);
  });

  it("rejects invalid transition", async () => {
    const create = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({
        table_id: tableId,
        items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 10 }],
      });
    const id = create.body.order.id;
    const res = await request(app)
      .patch(`/api/orders/${id}/status`)
      .set(auth())
      .send({ status: "paid" });
    expect(res.status).toBe(400);
  });

  it("pays an order in preparing status", async () => {
    const create = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({
        table_id: tableId,
        items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 10 }],
      });
    const id = create.body.order.id;
    await request(app).patch(`/api/orders/${id}/status`).set(auth()).send({ status: "confirmed" });
    await request(app).patch(`/api/orders/${id}/status`).set(auth()).send({ status: "preparing" });

    const res = await request(app)
      .post(`/api/orders/${id}/payments`)
      .set(auth())
      .send({ amount: 10, payment_method: "cash" });
    expect(res.status).toBe(200);
    expect(res.body.payment).toBeTruthy();
  });

  it("returns one table's orders with the totals the till needs", async () => {
    const create = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({
        table_id: tableId,
        items: [{ menu_item_id: menuItemId, quantity: 2, unit_price: 10 }],
      });
    expect(create.status).toBe(201);
    const id = create.body.order.id;

    const res = await request(app).get(`/api/orders?table_id=${tableId}`).set(auth());
    expect(res.status).toBe(200);
    const found = res.body.orders.find((order) => order.id === id);
    expect(found).toBeTruthy();
    expect(found.payment_status).not.toBe("paid");
    expect(found.items.length).toBeGreaterThanOrEqual(1);
    // The till shows these stored totals instead of re-adding them.
    expect(found).toHaveProperty("subtotal");
    expect(found).toHaveProperty("discount_total");
    expect(found).toHaveProperty("tax_amount");
    expect(Number(found.grand_total)).toBeGreaterThan(0);
  });

  it("rejects a malformed table_id filter", async () => {
    const res = await request(app).get("/api/orders?table_id=nope").set(auth());
    expect(res.status).toBe(400);
  });
});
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

describe("discounts", () => {
  it("creates a discount", async () => {
    const res = await request(app)
      .post("/api/discounts")
      .set(auth())
      .send({ name: "Test Promo", type: "fixed", value: 5 });
    expect(res.status).toBe(201);
    expect(res.body.discount.id).toBeTruthy();
  });

  it("lists discounts", async () => {
    const res = await request(app).get("/api/discounts").set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.discounts)).toBe(true);
  });

  it("applies and removes a discount on an order", async () => {
    const orderRes = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({ table_id: tableId, items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 10 }] });
    const orderId = orderRes.body.order.id;

    const dRes = await request(app)
      .post("/api/discounts")
      .set(auth())
      .send({ name: "Order Disc", type: "fixed", value: 2 });
    const discountId = dRes.body.discount.id;

    const apply = await request(app)
      .post(`/api/orders/${orderId}/discounts`)
      .set(auth())
      .send({ discount_id: discountId, type: "fixed", amount: 2 });
    expect(apply.status).toBe(200);
    expect(apply.body.order).toBeTruthy();

    const rowId = apply.body.discount.id;
    const remove = await request(app)
      .delete(`/api/orders/${orderId}/discounts/${rowId}`)
      .set(auth());
    expect(remove.status).toBe(200);
  });
});
"use strict";

const request = require("supertest");
const app = require("../src/app");
const { pool } = require("../src/db/pool");

let token;
let tableId;
let menuItemId;

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app).post("/api/auth/login").send({ phone: "0501111111", password: "Admin@1234" });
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

describe("promotions", () => {
  it("creates, updates, and disables a promotion", async () => {
    const create = await request(app).post("/api/discounts").set(auth()).send({
      name: "Happy Hour", type: "percent", value: 15, auto_apply: true, promotion_kind: "happy_hour",
    });
    expect(create.status).toBe(201);
    const id = create.body.discount.id;

    const upd = await request(app).patch(`/api/discounts/${id}`).set(auth()).send({ value: 20 });
    expect(upd.status).toBe(200);

    const del = await request(app).delete(`/api/discounts/${id}`).set(auth());
    expect([200, 204]).toContain(del.status);
  });

  it("auto-applies an eligible promotion to an order", async () => {
    const dRes = await request(app).post("/api/discounts").set(auth()).send({
      name: "AutoPromo", type: "percent", value: 5, auto_apply: true, promotion_kind: "auto",
    });
    const discountId = dRes.body.discount.id;

    const orderRes = await request(app).post("/api/orders").set(auth()).send({
      table_id: tableId, items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 20 }],
    });
    const orderId = orderRes.body.order.id;

    const apply = await request(app).post(`/api/orders/${orderId}/promotions/auto-apply`).set(auth());
    expect(apply.status).toBe(200);
    expect(apply.body.count).toBeGreaterThanOrEqual(1);

    // cleanup
    await pool.query("DELETE FROM order_discounts WHERE discount_id = $1", [discountId]);
    await pool.query("DELETE FROM discounts WHERE id = $1", [discountId]);
  });
});
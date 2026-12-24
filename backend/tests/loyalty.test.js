"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let token;
let customerId;
let tableId;
let menuItemId;

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app).post("/api/auth/login").send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;

  const cust = await request(app).post("/api/customers").set({ Authorization: `Bearer ${token}` }).send({ name: "Loyalty Test", phone: "0588888888" });
  customerId = cust.body.customer.id;
  await request(app).post(`/api/customers/${customerId}/loyalty`).set({ Authorization: `Bearer ${token}` }).send({ points: 25, reason: "seed", replace: true });

  const t = await pool.query("SELECT id FROM tables WHERE id = 'e0000000-0000-0000-0000-000000000001'");
  tableId = t.rows[0].id;
  const m = await pool.query("SELECT id FROM menu_items WHERE id = 'c0000000-0000-0000-0000-000000000001'");
  menuItemId = m.rows[0].id;
});

afterAll(async () => {
  await pool.query("DELETE FROM order_discounts WHERE order_id IN (SELECT id FROM orders WHERE customer_id = $1)", [customerId]);
  await pool.query("DELETE FROM orders WHERE customer_id = $1", [customerId]);
  await pool.query("DELETE FROM customers WHERE id = $1", [customerId]);
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

describe("loyalty", () => {
  it("redeems loyalty points against an order", async () => {
    const orderRes = await request(app).post("/api/orders").set(auth()).send({
      table_id: tableId, customer_id: customerId, items: [{ menu_item_id: menuItemId, quantity: 1, unit_price: 20 }],
    });
    const orderId = orderRes.body.order.id;

    const redeem = await request(app).post(`/api/orders/${orderId}/loyalty/redeem`).set(auth()).send({ points: 5 });
    expect(redeem.status).toBe(200);
    expect(redeem.body.points_redeemed).toBe(5);
  });

  it("returns customer insights", async () => {
    const res = await request(app).get(`/api/customers/${customerId}/insights`).set(auth());
    expect(res.status).toBe(200);
    expect(res.body.insights).toBeTruthy();
  });

  it("returns aggregate customer insights", async () => {
    const res = await request(app).get("/api/customers/insights").set(auth());
    expect(res.status).toBe(200);
    expect(res.body.aggregate).toBeTruthy();
  });
});
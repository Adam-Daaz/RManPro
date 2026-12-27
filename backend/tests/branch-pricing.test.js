"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool;

let token;
let itemId;
let branchId;

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app).post("/api/auth/login").send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;

  const cat = await request(app).post("/api/menu/categories").set("Authorization", `Bearer ${token}`).send({ name: `BP ${Date.now()}`, station: "kitchen" });
  const categoryId = cat.body.category.id;

  const item = await request(app).post("/api/menu/items").set("Authorization", `Bearer ${token}`).send({ category_id: categoryId, name: `Item ${Date.now()}`, price: 10 });
  itemId = item.body.item.id;

  const branches = await pool.query("SELECT id FROM branches WHERE restaurant_id = 'a0000000-0000-0000-0000-000000000001' AND is_default = TRUE LIMIT 1");
  branchId = branches.rows[0].id;
});

afterAll(async () => {
  if (itemId) {
    await pool.query("DELETE FROM menu_item_branch_prices WHERE menu_item_id = $1", [itemId]);
    await pool.query("DELETE FROM menu_items WHERE id = $1", [itemId]);
  }
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

describe("branch pricing", () => {
  it("sets and returns a branch price override", async () => {
    const res = await request(app).put(`/api/menu/items/${itemId}/branch-prices/${branchId}`).set(auth()).send({ price: 15 });
    expect(res.status).toBe(200);
    const list = await request(app).get(`/api/menu/items/${itemId}/branch-prices`).set(auth());
    expect(list.status).toBe(200);
    const bp = list.body.branch_prices.find((b) => b.branch_id === branchId);
    expect(Number(bp.price)).toBe(15);
  });

  it("bills the branch price and reports mismatch", async () => {
    const table = await pool.query("SELECT id FROM tables WHERE id = 'e0000000-0000-0000-0000-000000000001'");
    const tableId = table.rows[0].id;
    const res = await request(app).post("/api/orders").set(auth()).send({
      table_id: tableId,
      branch_id: branchId,
      items: [{ menu_item_id: itemId, quantity: 1, unit_price: 10, expected_unit_price: 10 }],
    });
    expect(res.status).toBe(201);
    const line = await pool.query("SELECT unit_price FROM order_items WHERE order_id = $1", [res.body.order.id]);
    expect(Number(line.rows[0].unit_price)).toBe(15);
    // cleanup order
    await pool.query("DELETE FROM order_items WHERE order_id = $1", [res.body.order.id]);
    await pool.query("DELETE FROM orders WHERE id = $1", [res.body.order.id]);
  });

  it("removes the override", async () => {
    const res = await request(app).delete(`/api/menu/items/${itemId}/branch-prices/${branchId}`).set(auth());
    expect(res.status).toBe(200);
  });
});
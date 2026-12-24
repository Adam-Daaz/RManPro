"use strict";

/**
 * Phase 4 of the URY plan — a course on the menu item.
 *
 * The course is a label only: the manager types it, the POS and the kitchen show
 * one course at a time, and nothing starts a course by itself. These tests pin
 * the parts that must not drift: the stored value, the catalog the till caches,
 * the course that rides along with every order line, and the length limit.
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let managerToken;
let cashierToken;
let categoryId;
let itemId;
let orderId;

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function login(phone, password) {
  const res = await request(app).post("/api/auth/login").send({ phone, password });
  if (res.status !== 200) throw new Error(`login failed for ${phone}: ${res.status}`);
  return res.body.access_token;
}

beforeAll(async () => {
  await pool.query("SELECT 1");
  managerToken = await login("0502222222", "Admin@1234");
  cashierToken = await login("0503333333", "123456");

  const suffix = String(Date.now()).slice(-6);
  const category = await request(app)
    .post("/api/menu/categories")
    .set(auth(managerToken))
    .send({ name: `كورس ${suffix}`, station: "kitchen" });
  expect(category.status).toBe(201);
  categoryId = category.body.category.id;

  const item = await request(app)
    .post("/api/menu/items")
    .set(auth(managerToken))
    .send({
      category_id: categoryId,
      name: `صنف كورس ${suffix}`,
      price: 30,
      course: "مقبلات",
      course_sort: 2,
    });
  expect(item.status).toBe(201);
  itemId = item.body.item.id;
});

afterAll(async () => {
  if (orderId) await pool.query("DELETE FROM orders WHERE id = $1", [orderId]);
  if (itemId) await pool.query("UPDATE menu_items SET is_active = FALSE WHERE id = $1", [itemId]);
  if (categoryId) await pool.query("UPDATE categories SET is_active = FALSE WHERE id = $1", [categoryId]);
  await pool.end();
});

describe("menu item course", () => {
  it("stores the course and its order, and returns them with the menu", async () => {
    const stored = await pool.query("SELECT course, course_sort FROM menu_items WHERE id = $1", [itemId]);
    expect(stored.rows[0].course).toBe("مقبلات");
    expect(stored.rows[0].course_sort).toBe(2);

    const menu = await request(app).get("/api/menu").set(auth(managerToken));
    expect(menu.status).toBe(200);
    const category = menu.body.categories.find((c) => c.id === categoryId);
    expect(category).toBeTruthy();
    const item = category.items.find((i) => i.id === itemId);
    expect(item.course).toBe("مقبلات");
    expect(item.course_sort).toBe(2);
  });

  it("sends the course in the catalog the till caches", async () => {
    const res = await request(app).get("/api/sync/catalog").set(auth(cashierToken));
    expect(res.status).toBe(200);
    const row = res.body.items.find((i) => i.id === itemId);
    expect(row.course).toBe("مقبلات");
    expect(row.course_sort).toBe(2);
  });

  it("carries the course on the order line the kitchen reads", async () => {
    const created = await request(app)
      .post("/api/orders")
      .set(auth(cashierToken))
      .send({ order_type: "takeaway", items: [{ menu_item_id: itemId, quantity: 1 }] });
    expect(created.status).toBe(201);
    orderId = created.body.order.id;

    const list = await request(app).get("/api/orders").set(auth(cashierToken));
    expect(list.status).toBe(200);
    const order = list.body.orders.find((o) => o.id === orderId);
    expect(order).toBeTruthy();
    expect(order.items[0].course).toBe("مقبلات");
  });

  it("clears the course and refuses one longer than the limit", async () => {
    const tooLong = await request(app)
      .patch(`/api/menu/items/${itemId}`)
      .set(auth(managerToken))
      .send({ course: "x".repeat(41) });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error.code).toBe("validation_error");

    const cleared = await request(app)
      .patch(`/api/menu/items/${itemId}`)
      .set(auth(managerToken))
      .send({ course: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.item.course).toBeNull();
  });
});

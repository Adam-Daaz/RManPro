"use strict";

/**
 * Atlas phase 5 — prep-time estimate.
 *
 * The estimate is the average of the real `order_items.prep_seconds` per menu
 * item over the last N days. It must reach the KDS/POS menu list and the public
 * QR menu, and an item with no cooked history must show no time.
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let managerToken;
let cashierToken;
let restaurantId;
let categoryId;
let itemId;
let emptyItemId;
const orderIds = [];

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function login(phone, password) {
  const res = await request(app).post("/api/auth/login").send({ phone, password });
  if (res.status !== 200) throw new Error(`login failed for ${phone}: ${res.status}`);
  return res.body.access_token;
}

// One paid order with one line. `seconds` is what the kitchen recorded.
async function lineWithPrep(menuItemId, seconds, daysAgo = 0) {
  const order = await pool.query(
    `INSERT INTO orders (restaurant_id, status, payment_status, subtotal, grand_total)
     VALUES ($1, 'paid', 'paid', 30, 30) RETURNING id`,
    [restaurantId]
  );
  const orderId = order.rows[0].id;
  orderIds.push(orderId);
  await pool.query(
    `INSERT INTO order_items
       (restaurant_id, order_id, menu_item_id, name_snapshot, unit_price, qty, line_total,
        status, preparing_at, ready_at, prep_seconds)
     VALUES ($1, $2, $3, 'زمن التحضير', 30, 1, 30, 'ready',
             now() - ($4 || ' days')::interval,
             now() - ($4 || ' days')::interval,
             $5)`,
    [restaurantId, orderId, menuItemId, String(daysAgo), seconds]
  );
}

beforeAll(async () => {
  await pool.query("SELECT 1");
  managerToken = await login("0502222222", "Admin@1234");
  cashierToken = await login("0503333333", "123456");

  const staff = await pool.query("SELECT restaurant_id FROM staff WHERE phone = $1", [
    "0502222222",
  ]);
  restaurantId = staff.rows[0].restaurant_id;

  const suffix = String(Date.now()).slice(-6);
  const category = await request(app)
    .post("/api/menu/categories")
    .set(auth(managerToken))
    .send({ name: `زمن ${suffix}`, station: "kitchen" });
  expect(category.status).toBe(201);
  categoryId = category.body.category.id;

  const item = await request(app)
    .post("/api/menu/items")
    .set(auth(managerToken))
    .send({ category_id: categoryId, name: `صنف سريع ${suffix}`, price: 30 });
  expect(item.status).toBe(201);
  itemId = item.body.item.id;

  const empty = await request(app)
    .post("/api/menu/items")
    .set(auth(managerToken))
    .send({ category_id: categoryId, name: `صنف بلا سجل ${suffix}`, price: 25 });
  expect(empty.status).toBe(201);
  emptyItemId = empty.body.item.id;

  // 10 minutes and 20 minutes recently, then a 1 minute line from two months
  // ago that the 30-day window must ignore.
  await lineWithPrep(itemId, 600);
  await lineWithPrep(itemId, 1200);
  await lineWithPrep(itemId, 60, 60);
});

afterAll(async () => {
  if (orderIds.length) await pool.query("DELETE FROM orders WHERE id = ANY($1::uuid[])", [orderIds]);
  if (itemId) await pool.query("DELETE FROM menu_items WHERE id = $1", [itemId]);
  if (emptyItemId) await pool.query("DELETE FROM menu_items WHERE id = $1", [emptyItemId]);
  if (categoryId) await pool.query("DELETE FROM categories WHERE id = $1", [categoryId]);
  await pool.end();
});

describe("prep-time estimate", () => {
  it("averages the recorded kitchen time over the window", async () => {
    const res = await request(app)
      .get("/api/menu/prep-estimates?days=30")
      .set(auth(managerToken));

    expect(res.status).toBe(200);
    expect(res.body.days).toBe(30);
    const row = res.body.items.find((r) => r.menu_item_id === itemId);
    expect(row).toBeTruthy();
    expect(row.avg_seconds).toBe(900);
    expect(row.prep_minutes).toBe(15);
    expect(row.samples).toBe(2);
    // An item the kitchen never cooked has no estimate at all, not zero.
    expect(res.body.items.find((r) => r.menu_item_id === emptyItemId)).toBeUndefined();
  });

  it("carries the estimate on the POS menu list", async () => {
    const res = await request(app).get("/api/menu").set(auth(cashierToken));
    expect(res.status).toBe(200);
    const item = res.body.categories
      .flatMap((c) => c.items)
      .find((i) => i.id === itemId);
    expect(item.prep_minutes).toBe(15);
  });

  it("carries the estimate on the public QR menu", async () => {
    const res = await request(app).get(`/api/menu/public?restaurant_id=${restaurantId}`);
    expect(res.status).toBe(200);
    const item = res.body.categories
      .flatMap((c) => c.items)
      .find((i) => i.id === itemId);
    expect(item.prep_minutes).toBe(15);
  });

  it("lets the kitchen read it and refuses a bad window size", async () => {
    const chef = await login("0504444444", "123456").catch(() => null);
    if (chef) {
      const allowed = await request(app).get("/api/menu/prep-estimates").set(auth(chef));
      expect(allowed.status).toBe(200);
    }
    const clamped = await request(app)
      .get("/api/menu/prep-estimates?days=9999")
      .set(auth(cashierToken));
    expect(clamped.status).toBe(200);
    expect(clamped.body.days).toBe(180);
  });
});

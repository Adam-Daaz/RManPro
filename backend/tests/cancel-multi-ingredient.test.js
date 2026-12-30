"use strict";

/**
 * A cancelled line can use more than one stock item: two direct ingredients
 * plus a sub-recipe. Every ingredient row gets its own ledger key, because
 * uq_inventory_transactions_idempotency is UNIQUE (restaurant_id,
 * idempotency_key) and one key per line broke on the second ingredient.
 *
 * Each case checks the stock against the ledger:
 *   SUM(qty_change) of an order's rows for an item == the stock change.
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

const ADMIN_HASH = "$2b$10$z07s7V8PUuBwal5UzEU2BuFu/Ddsw1f6Q0JGth1bknch7NpNnxSpy";
const PASSWORD = "Admin@1234";
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const phone = () => "05" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0");

let A;
let categoryId;
let dish;
let sauce;
const mat = {};

// Per one dish: 100 g of mat.one, 50 g of mat.two, 2 portions of the sauce.
// Per one sauce: 30 g of mat.three.
const PER_DISH = () => ({
  [mat.one.id]: 100,
  [mat.two.id]: 50,
  [mat.three.id]: 60,
});
const STOCK_START = 1000;

async function makeTenant() {
  const r = await pool.query(
    `INSERT INTO restaurants (name, legal_name, vat_number, cr_number, phone, address,
                              timezone, tax_mode, tax_rate, service_charge_rate, is_active)
     VALUES ($1, $1, '3000000000000c77', '1010000077', '0110000077', 'الرياض',
             'Asia/Riyadh', 'inclusive', 0.15, 0, TRUE)
     RETURNING id`,
    [`مطعم بنود ${Date.now()}`]
  );
  const id = r.rows[0].id;
  const p = phone();
  await pool.query(
    `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, monthly_salary, hired_at)
     VALUES ($1, 'مدير البنود', $2, 'admin', $3, 9000, '2025-01-01')`,
    [id, p, ADMIN_HASH]
  );
  const login = await request(app).post("/api/auth/login").send({ phone: p, password: PASSWORD });
  if (login.status !== 200) throw new Error(`login failed: ${login.status}`);
  const branch = await pool.query(
    "INSERT INTO branches (restaurant_id, name, is_default) VALUES ($1, 'الرئيسي', TRUE) RETURNING id",
    [id]
  );
  return { id, token: login.body.access_token, branchId: branch.rows[0].id };
}

async function makeMenuItem(name) {
  const res = await request(app)
    .post("/api/menu/items")
    .set(auth(A.token))
    .send({ category_id: categoryId, name, price: 20 });
  expect(res.status).toBe(201);
  return res.body.item.id;
}

async function makeMaterial(name) {
  const res = await request(app)
    .post("/api/inventory")
    .set(auth(A.token))
    .send({
      name: `${name} ${Date.now()}`,
      unit: "g",
      quantity: STOCK_START,
      unit_cost: 0.1,
      conversion_factor: 1,
      yield_pct: 100,
      branch_id: A.branchId,
    });
  expect(res.status).toBe(201);
  return res.body.item;
}

beforeAll(async () => {
  await pool.query("SELECT 1");
  A = await makeTenant();
  const cat = await pool.query(
    "INSERT INTO categories (restaurant_id, name, station) VALUES ($1, 'مأكولات', 'kitchen') RETURNING id",
    [A.id]
  );
  categoryId = cat.rows[0].id;
  dish = await makeMenuItem("طبق البنود");
  sauce = await makeMenuItem("صلصة البنود");
  mat.one = await makeMaterial("مادة أولى");
  mat.two = await makeMaterial("مادة ثانية");
  mat.three = await makeMaterial("مادة الصلصة");

  await pool.query(
    `INSERT INTO inventory_usage (restaurant_id, menu_item_id, inventory_item_id, qty_per_unit, group_type)
     VALUES ($1, $2, $3, 100, 'food'), ($1, $2, $4, 50, 'food')`,
    [A.id, dish, mat.one.id, mat.two.id]
  );
  await pool.query(
    `INSERT INTO inventory_usage (restaurant_id, menu_item_id, sub_menu_item_id, qty_per_unit, group_type)
     VALUES ($1, $2, $3, 2, 'food')`,
    [A.id, dish, sauce]
  );
  await pool.query(
    `INSERT INTO inventory_usage (restaurant_id, menu_item_id, inventory_item_id, qty_per_unit, group_type)
     VALUES ($1, $2, $3, 30, 'food')`,
    [A.id, sauce, mat.three.id]
  );
});

afterAll(async () => {
  await pool.end();
});

const ids = () => [mat.one.id, mat.two.id, mat.three.id];

async function stockOf(itemId) {
  const r = await pool.query(
    "SELECT quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2",
    [itemId, A.branchId]
  );
  return r.rows.length ? Number(r.rows[0].quantity) : 0;
}

async function stock() {
  const out = {};
  for (const id of ids()) out[id] = await stockOf(id);
  return out;
}

async function ledger(orderId) {
  const r = await pool.query(
    `SELECT inventory_item_id, type, qty_change, informational_qty
       FROM inventory_transactions
      WHERE order_id = $1 AND inventory_item_id = ANY($2::uuid[])
      ORDER BY inventory_item_id, type`,
    [orderId, ids()]
  );
  return r.rows;
}

async function rowsFor(orderId) {
  const rows = await ledger(orderId);
  const byItem = {};
  for (const id of ids()) byItem[id] = rows.filter((r) => r.inventory_item_id === id);
  return byItem;
}

async function sumFor(orderId, itemId) {
  const r = await pool.query(
    `SELECT COALESCE(SUM(qty_change), 0) AS s FROM inventory_transactions
      WHERE order_id = $1 AND inventory_item_id = $2`,
    [orderId, itemId]
  );
  return Number(r.rows[0].s);
}

/** The stock change and the ledger must agree for every ingredient. */
async function expectLedgerMatchesStock(orderId, before, after) {
  for (const id of ids()) {
    expect(after[id] - before[id]).toBeCloseTo(await sumFor(orderId, id), 3);
  }
}

async function confirmedOrder(qty) {
  const created = await request(app)
    .post("/api/orders")
    .set(auth(A.token))
    .send({ order_type: "takeaway", items: [{ menu_item_id: dish, quantity: qty, unit_price: 20 }] });
  expect(created.status).toBe(201);
  const orderId = created.body.order.id;
  const confirmed = await request(app)
    .patch(`/api/orders/${orderId}/status`)
    .set(auth(A.token))
    .send({ status: "confirmed" });
  expect(confirmed.status).toBe(200);
  const line = await pool.query("SELECT id FROM order_items WHERE order_id = $1", [orderId]);
  return { orderId, lineId: line.rows[0].id };
}

const cancelLine = (orderId, lineId, body) =>
  request(app).post(`/api/orders/${orderId}/items/${lineId}/cancel`).set(auth(A.token)).send(body);

const callFunction = (lineId, qty, mode) =>
  pool.query("SELECT cancel_order_item_inventory($1, $2, $3, $4) AS r", [A.id, lineId, qty, mode]);

describe("cancel a line with two ingredients and a sub-recipe", () => {
  it("return gives one refund row per ingredient and stock back", async () => {
    const before = await stock();
    const { orderId, lineId } = await confirmedOrder(2);
    const afterConfirm = await stock();
    // The confirmation trigger took every ingredient, the sub-recipe included.
    for (const id of ids()) expect(afterConfirm[id]).toBeCloseTo(before[id] - PER_DISH()[id] * 2, 3);

    const res = await cancelLine(orderId, lineId, { disposition: "return" });
    expect(res.status).toBe(200);

    const rows = await rowsFor(orderId);
    const after = await stock();
    for (const id of ids()) {
      const refunds = rows[id].filter((r) => r.type === "refund_in");
      expect(refunds).toHaveLength(1);
      expect(Number(refunds[0].qty_change)).toBeCloseTo(PER_DISH()[id] * 2, 3);
      expect(after[id]).toBeCloseTo(before[id], 3);
    }
    await expectLedgerMatchesStock(orderId, before, after);
  });

  it("waste writes one informational row per ingredient and keeps the stock down", async () => {
    const before = await stock();
    const { orderId, lineId } = await confirmedOrder(1);
    const res = await cancelLine(orderId, lineId, { disposition: "waste", reason: "احترق" });
    expect(res.status).toBe(200);

    const rows = await rowsFor(orderId);
    const after = await stock();
    for (const id of ids()) {
      const waste = rows[id].filter((r) => r.type === "cancel_waste");
      expect(waste).toHaveLength(1);
      expect(Number(waste[0].qty_change)).toBe(0);
      expect(Number(waste[0].informational_qty)).toBeCloseTo(PER_DISH()[id], 3);
      expect(after[id]).toBeCloseTo(before[id] - PER_DISH()[id], 3);
    }
    await expectLedgerMatchesStock(orderId, before, after);
  });

  it("a partial return splits every ingredient between stock and waste", async () => {
    const before = await stock();
    const { orderId, lineId } = await confirmedOrder(2);
    const res = await cancelLine(orderId, lineId, {
      disposition: "return",
      returned_qty: 1,
      reason: "واحد رجع",
    });
    expect(res.status).toBe(200);

    const rows = await rowsFor(orderId);
    const after = await stock();
    for (const id of ids()) {
      const refunds = rows[id].filter((r) => r.type === "refund_in");
      const waste = rows[id].filter((r) => r.type === "cancel_waste");
      expect(refunds).toHaveLength(1);
      expect(waste).toHaveLength(1);
      expect(Number(refunds[0].qty_change)).toBeCloseTo(PER_DISH()[id], 3);
      expect(Number(waste[0].informational_qty)).toBeCloseTo(PER_DISH()[id], 3);
      expect(after[id]).toBeCloseTo(before[id] - PER_DISH()[id], 3);
    }
    await expectLedgerMatchesStock(orderId, before, after);
  });

  it("a repeated cancel changes nothing and raises no 500", async () => {
    const { orderId, lineId } = await confirmedOrder(2);
    const first = await cancelLine(orderId, lineId, { disposition: "return" });
    expect(first.status).toBe(200);
    const stockAfterFirst = await stock();
    const rowsAfterFirst = (await ledger(orderId)).length;

    const second = await cancelLine(orderId, lineId, { disposition: "return" });
    expect(second.status).toBe(200);
    expect((await ledger(orderId)).length).toBe(rowsAfterFirst);
    expect(await stock()).toEqual(stockAfterFirst);

    // The database function alone is a no-op on the second call too.
    const direct = await callFunction(lineId, 2, "return");
    expect(Number(direct.rows[0].r)).toBe(0);
    expect((await ledger(orderId)).length).toBe(rowsAfterFirst);
    expect(await stock()).toEqual(stockAfterFirst);
  });

  it("a repeated waste-only cancel changes nothing either", async () => {
    const { orderId, lineId } = await confirmedOrder(1);
    const first = await cancelLine(orderId, lineId, { disposition: "waste" });
    expect(first.status).toBe(200);
    const stockAfterFirst = await stock();
    const rowsAfterFirst = (await ledger(orderId)).length;

    const second = await cancelLine(orderId, lineId, { disposition: "waste" });
    expect(second.status).toBe(200);
    expect((await ledger(orderId)).length).toBe(rowsAfterFirst);
    expect(await stock()).toEqual(stockAfterFirst);

    // No ':return' row exists here, so the guard must catch the waste row.
    const direct = await callFunction(lineId, 1, "waste");
    expect(Number(direct.rows[0].r)).toBe(0);
    expect((await ledger(orderId)).length).toBe(rowsAfterFirst);
    expect(await stock()).toEqual(stockAfterFirst);
  });

  it("a return cancel followed by waste and return retries changes nothing", async () => {
    const before = await stock();
    const { orderId, lineId } = await confirmedOrder(2);
    const first = await cancelLine(orderId, lineId, { disposition: "return" });
    expect(first.status).toBe(200);
    const stockAfterFirst = await stock();
    const rowsAfterFirst = (await ledger(orderId)).length;
    // Stock is back to where it started: every material was returned once.
    for (const id of ids()) expect(stockAfterFirst[id]).toBeCloseTo(before[id], 3);

    const againWaste = await cancelLine(orderId, lineId, { disposition: "waste" });
    expect(againWaste.status).toBe(200);
    const againReturn = await cancelLine(orderId, lineId, { disposition: "return" });
    expect(againReturn.status).toBe(200);

    expect((await ledger(orderId)).length).toBe(rowsAfterFirst);
    expect(await stock()).toEqual(stockAfterFirst);
  });

  it("cancelling an unconfirmed order with no disposition behaves as keep", async () => {
    const before = await stock();
    const created = await request(app)
      .post("/api/orders")
      .set(auth(A.token))
      .send({ order_type: "takeaway", items: [{ menu_item_id: dish, quantity: 2, unit_price: 20 }] });
    expect(created.status).toBe(201);
    const orderId = created.body.order.id;

    const res = await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set(auth(A.token))
      .send({ status: "cancelled" });
    expect(res.status).toBe(200);

    expect(await stock()).toEqual(before);
    expect(await ledger(orderId)).toHaveLength(0);
    const lines = await pool.query(
      "SELECT status FROM order_items WHERE order_id = $1",
      [orderId]
    );
    expect(lines.rows.map((r) => r.status)).toEqual(["cancelled"]);
  });
});

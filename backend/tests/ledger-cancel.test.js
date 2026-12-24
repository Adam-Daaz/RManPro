"use strict";

/**
 * The inventory ledger must agree with the stock in every cancel mode.
 *
 * Before 75_ledger_waste.sql the waste row of a cancelled line carried a
 * negative qty_change although the materials were already deducted when the
 * order was confirmed, so summing an order's rows rebuilt a lower stock than
 * the real one. The waste quantity is now informational (qty_change = 0 plus
 * informational_qty) and every waste report reads it through
 * inventory_waste_movements, so the reported waste stays the same.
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
let burger;
let material;

async function makeTenant() {
  const r = await pool.query(
    `INSERT INTO restaurants (name, legal_name, vat_number, cr_number, phone, address,
                              timezone, tax_mode, tax_rate, service_charge_rate, is_active)
     VALUES ($1, $1, '3000000000000c01', '1010000010', '0110000010', 'الرياض',
             'Asia/Riyadh', 'inclusive', 0.15, 0, TRUE)
     RETURNING id`,
    [`مطعم دفتر ${Date.now()}`]
  );
  const id = r.rows[0].id;
  const p = phone();
  await pool.query(
    `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, monthly_salary, hired_at)
     VALUES ($1, 'مدير الدفتر', $2, 'admin', $3, 9000, '2025-01-01')`,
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

beforeAll(async () => {
  await pool.query("SELECT 1");
  A = await makeTenant();
  const cat = await pool.query(
    "INSERT INTO categories (restaurant_id, name, station) VALUES ($1, 'مأكولات', 'kitchen') RETURNING id",
    [A.id]
  );
  const item = await request(app)
    .post("/api/menu/items")
    .set(auth(A.token))
    .send({ category_id: cat.rows[0].id, name: "برجر الدفتر", price: 20 });
  expect(item.status).toBe(201);
  burger = item.body.item.id;

  const mat = await request(app)
    .post("/api/inventory")
    .set(auth(A.token))
    .send({
      name: "لحم الدفتر " + Date.now(),
      unit: "g",
      quantity: 1000,
      unit_cost: 0.1,
      conversion_factor: 1,
      yield_pct: 100,
      branch_id: A.branchId,
    });
  expect(mat.status).toBe(201);
  material = mat.body.item;
  await pool.query(
    `INSERT INTO inventory_usage (restaurant_id, menu_item_id, inventory_item_id, qty_per_unit, group_type)
     VALUES ($1, $2, $3, 200, 'food')`,
    [A.id, burger, material.id]
  );
});

afterAll(async () => {
  await pool.end();
});

async function stockOf() {
  const r = await pool.query(
    "SELECT quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2",
    [material.id, A.branchId]
  );
  return r.rows.length ? Number(r.rows[0].quantity) : 0;
}

async function ledgerSum(orderId) {
  const r = await pool.query(
    "SELECT COALESCE(SUM(qty_change), 0) AS s FROM inventory_transactions WHERE order_id = $1 AND inventory_item_id = $2",
    [orderId, material.id]
  );
  return Number(r.rows[0].s);
}

async function wasteQtyOf() {
  const r = await pool.query(
    `SELECT COALESCE(SUM(waste_qty), 0) AS q FROM inventory_waste_movements
      WHERE restaurant_id = $1 AND inventory_item_id = $2`,
    [A.id, material.id]
  );
  return Number(r.rows[0].q);
}

async function confirmedOrder(qty) {
  const created = await request(app)
    .post("/api/orders")
    .set(auth(A.token))
    .send({ order_type: "takeaway", items: [{ menu_item_id: burger, quantity: qty, unit_price: 20 }] });
  expect(created.status).toBe(201);
  const orderId = created.body.order.id;
  const line = await pool.query("SELECT id FROM order_items WHERE order_id = $1", [orderId]);
  const before = await stockOf();
  const confirmed = await request(app)
    .patch(`/api/orders/${orderId}/status`)
    .set(auth(A.token))
    .send({ status: "confirmed" });
  expect(confirmed.status).toBe(200);
  return { orderId, lineId: line.rows[0].id, before };
}

const cancelLine = (orderId, lineId, body) =>
  request(app).post(`/api/orders/${orderId}/items/${lineId}/cancel`).set(auth(A.token)).send(body);

describe("ledger agrees with stock", () => {
  it("keep moves no stock, so the rows and the stock agree at zero", async () => {
    // keep is only valid before confirmation, when nothing was deducted.
    const created = await request(app)
      .post("/api/orders")
      .set(auth(A.token))
      .send({ order_type: "takeaway", items: [{ menu_item_id: burger, quantity: 1, unit_price: 20 }] });
    expect(created.status).toBe(201);
    const orderId = created.body.order.id;
    const line = await pool.query("SELECT id FROM order_items WHERE order_id = $1", [orderId]);
    const before = await stockOf();

    const res = await cancelLine(orderId, line.rows[0].id, { disposition: "keep" });
    expect(res.status).toBe(200);
    expect(await stockOf()).toBe(before);
    expect(await ledgerSum(orderId)).toBe(0);
  });

  it("a full return brings the line stock back and the rows sum to zero", async () => {
    const { orderId, lineId, before } = await confirmedOrder(2);
    const res = await cancelLine(orderId, lineId, { disposition: "return" });
    expect(res.status).toBe(200);
    expect(await stockOf()).toBe(before);
    expect(await ledgerSum(orderId)).toBe(0);
  });

  it("waste keeps the stock down, logs it once and reports the same waste", async () => {
    const { orderId, lineId, before } = await confirmedOrder(1);
    const wasteBefore = await wasteQtyOf();
    const res = await cancelLine(orderId, lineId, { disposition: "waste", reason: "احترق" });
    expect(res.status).toBe(200);
    expect(await stockOf()).toBe(before - 200);
    expect(await ledgerSum(orderId)).toBe(-200);
    expect(await wasteQtyOf()).toBe(wasteBefore + 200);

    const row = await pool.query(
      "SELECT type, qty_change, informational_qty, qty_after FROM inventory_transactions WHERE order_id = $1 AND type = 'cancel_waste'",
      [orderId]
    );
    expect(row.rows).toHaveLength(1);
    expect(Number(row.rows[0].qty_change)).toBe(0);
    expect(Number(row.rows[0].informational_qty)).toBe(200);
    expect(Number(row.rows[0].qty_after)).toBe(await stockOf());
  });

  it("a partial return sums to the returned quantity only", async () => {
    const { orderId, lineId, before } = await confirmedOrder(2);
    const wasteBefore = await wasteQtyOf();
    const res = await cancelLine(orderId, lineId, {
      disposition: "return",
      returned_qty: 1,
      reason: "واحد رجع",
    });
    expect(res.status).toBe(200);
    expect(await stockOf()).toBe(before - 200);
    expect(await ledgerSum(orderId)).toBe(-200);
    expect(await wasteQtyOf()).toBe(wasteBefore + 200);
  });

  it("the waste report counts the informational row like the old negative row", async () => {
    const reportQty = async () => {
      const res = await request(app)
        .get("/api/inventory/waste/report?from=2000-01-01&to=2100-01-01")
        .set(auth(A.token));
      expect(res.status).toBe(200);
      const row = (res.body.waste || []).find((r) => r.item_id === material.id);
      return row ? Number(row.qty) : 0;
    };
    const before = await reportQty();

    // The old shape: a negative waste row, as the backfill found it.
    const legacyOrder = await pool.query(
      `INSERT INTO inventory_transactions
         (restaurant_id, inventory_item_id, type, qty_change, qty_after, branch_id, note, idempotency_key)
       VALUES ($1, $2, 'waste', -150, 0, $3, 'legacy waste', 'item_cancel:' || gen_random_uuid() || ':legacy')
       RETURNING id`,
      [A.id, material.id, A.branchId]
    );
    // The new shape: the same quantity, informational only.
    await pool.query(
      `INSERT INTO inventory_transactions
         (restaurant_id, inventory_item_id, type, qty_change, informational_qty, qty_after, branch_id, note, idempotency_key)
       VALUES ($1, $2, 'cancel_waste', 0, 150, 0, $3, 'informational waste', 'item_cancel:' || gen_random_uuid() || ':waste')`,
      [A.id, material.id, A.branchId]
    );

    expect(await reportQty()).toBe(before + 300);
    // The ledger sum sees only the real movement, so it is untouched.
    const sum = await pool.query(
      "SELECT COALESCE(SUM(qty_change), 0) AS s FROM inventory_transactions WHERE id = $1",
      [legacyOrder.rows[0].id]
    );
    expect(Number(sum.rows[0].s)).toBe(-150);
  });

  it("refuses an informational row with a stock movement or no quantity", async () => {
    await expect(
      pool.query(
        `INSERT INTO inventory_transactions
           (restaurant_id, inventory_item_id, type, qty_change, informational_qty, branch_id)
         VALUES ($1, $2, 'cancel_waste', -5, 5, $3)`,
        [A.id, material.id, A.branchId]
      )
    ).rejects.toThrow(/inventory_transactions/);
    await expect(
      pool.query(
        `INSERT INTO inventory_transactions
           (restaurant_id, inventory_item_id, type, qty_change, branch_id)
         VALUES ($1, $2, 'cancel_waste', 0, $3)`,
        [A.id, material.id, A.branchId]
      )
    ).rejects.toThrow(/inventory_transactions/);
  });
});

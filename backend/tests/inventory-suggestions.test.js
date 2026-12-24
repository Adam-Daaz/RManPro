"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let token;
let branchA;
let itemId;
const supplier = `Suggestion Supplier ${Date.now()}`;
const createdPoIds = [];

const auth = () => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app).post("/api/auth/login").send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;

  const branch = await request(app)
    .post("/api/branches")
    .set(auth())
    .send({ name: `Suggest Branch ${Date.now()}` });
  expect(branch.status).toBe(201);
  branchA = branch.body.branch.id;

  // Start with 190 units, consume 150 over 30 days -> stock 40, average 5/day.
  // Reorder point 50, so the target stock is 50 and the suggested buy is 10.
  const item = await request(app)
    .post("/api/inventory")
    .set(auth())
    .send({
      name: `Suggestion Item ${Date.now()}`,
      unit: "pcs",
      quantity: 190,
      branch_id: branchA,
      reorder_point: 50,
      reorder_qty: 8,
      supplier,
      unit_cost: 2,
    });
  expect(item.status).toBe(201);
  itemId = item.body.item.id;

  const usage = await request(app)
    .post("/api/inventory/transactions")
    .set(auth())
    .send({ inventory_item_id: itemId, type: "usage", qty_change: 150, branch_id: branchA });
  expect(usage.status).toBe(201);
});

afterAll(async () => {
  if (createdPoIds.length) {
    await pool.query(
      "DELETE FROM purchase_order_items WHERE purchase_order_id = ANY($1::uuid[])",
      [createdPoIds]
    );
    await pool.query("DELETE FROM purchase_orders WHERE id = ANY($1::uuid[])", [createdPoIds]);
  }
  if (itemId) {
    const pos = await pool.query("SELECT id FROM purchase_orders WHERE supplier = $1", [supplier]);
    const ids = pos.rows.map((r) => r.id);
    if (ids.length) {
      await pool.query("DELETE FROM purchase_order_items WHERE purchase_order_id = ANY($1::uuid[])", [ids]);
      await pool.query("DELETE FROM purchase_orders WHERE id = ANY($1::uuid[])", [ids]);
    }
    await pool.query("DELETE FROM inventory_transactions WHERE inventory_item_id = $1", [itemId]);
    await pool.query("DELETE FROM inventory_stock WHERE inventory_item_id = $1", [itemId]);
    await pool.query("DELETE FROM inventory_items WHERE id = $1", [itemId]);
  }
  if (branchA) await pool.query("DELETE FROM branches WHERE id = $1", [branchA]);
  await pool.end();
});

describe("inventory purchase suggestions", () => {
  it("suggests the shortfall to reach the target stock", async () => {
    const res = await request(app)
      .get(`/api/inventory/suggestions?branch_id=${branchA}&cover_days=7`)
      .set(auth());
    expect(res.status).toBe(200);
    const row = res.body.items.find((it) => it.id === itemId);
    expect(row).toBeTruthy();
    expect(row.current_stock).toBe(40);
    expect(row.avg_daily_usage).toBe(5);
    expect(row.days_remaining).toBe(8);
    expect(row.suggested_qty).toBe(10);
    expect(row.on_order).toBe(0);
    expect(row.priority).toBe("normal");
    expect(row.estimated_cost).toBe(20);
  });

  it("subtracts quantities already on open purchase orders", async () => {
    const po = await request(app)
      .post("/api/inventory/purchase-orders")
      .set(auth())
      .send({
        branch_id: branchA,
        status: "ordered",
        items: [{ inventory_item_id: itemId, quantity: 6 }],
      });
    expect(po.status).toBe(201);
    createdPoIds.push(po.body.purchase_order.id);

    const res = await request(app)
      .get(`/api/inventory/suggestions?branch_id=${branchA}&cover_days=7`)
      .set(auth());
    expect(res.status).toBe(200);
    const row = res.body.items.find((it) => it.id === itemId);
    expect(row.on_order).toBe(6);
    expect(row.suggested_qty).toBe(4);
  });

  it("creates draft purchase orders from the suggestions, once", async () => {
    // Remove the seeded order so it does not count as an existing recent PO.
    const seededPo = createdPoIds.pop();
    await pool.query("DELETE FROM purchase_order_items WHERE purchase_order_id = $1", [seededPo]);
    await pool.query("DELETE FROM purchase_orders WHERE id = $1", [seededPo]);

    const first = await request(app)
      .post("/api/inventory/suggestions/order")
      .set(auth())
      .send({ branch_id: branchA, cover_days: 7 });
    expect([200, 201]).toContain(first.status);
    const created = first.body.created.find((po) => po.supplier === supplier);
    expect(created).toBeTruthy();
    expect(created.item_count).toBe(1);
    createdPoIds.push(created.id);

    const items = await pool.query(
      "SELECT quantity FROM purchase_order_items WHERE purchase_order_id = $1 AND inventory_item_id = $2",
      [created.id, itemId]
    );
    expect(items.rows).toHaveLength(1);
    expect(Number(items.rows[0].quantity)).toBe(10);

    const second = await request(app)
      .post("/api/inventory/suggestions/order")
      .set(auth())
      .send({ branch_id: branchA, cover_days: 7 });
    // The new draft PO now counts as on order, so the shortfall is covered
    // and a second click creates nothing.
    expect(second.status).toBe(200);
    expect(second.body.created).toHaveLength(0);
    expect(second.body.skipped).toEqual([]);
  });

  it("validates cover_days and branch_id", async () => {
    const badDays = await request(app).get("/api/inventory/suggestions?cover_days=0").set(auth());
    expect(badDays.status).toBe(400);
    expect(badDays.body.error.code).toBe("validation_error");

    const badBranch = await request(app)
      .get("/api/inventory/suggestions?branch_id=00000000-0000-0000-0000-0000000000ff")
      .set(auth());
    expect(badBranch.status).toBe(400);
  });
});

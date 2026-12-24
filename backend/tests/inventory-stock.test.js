"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

const RESTAURANT_ID = "a0000000-0000-0000-0000-000000000001";

let token;
let branchA;
let branchB;
let itemId;
let payItemId;
let payMenuItemId;
let payCategoryId;
let payOrderId;
let splitOrderId;
let confirmOrderId;

const auth = () => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;

  const a = await request(app)
    .post("/api/branches")
    .set(auth())
    .send({ name: "Stock A " + Date.now() });
  const b = await request(app)
    .post("/api/branches")
    .set(auth())
    .send({ name: "Stock B " + Date.now() });
  expect(a.status).toBe(201);
  expect(b.status).toBe(201);
  branchA = a.body.branch.id;
  branchB = b.body.branch.id;

  const item = await request(app)
    .post("/api/inventory")
    .set(auth())
    .send({
      name: "Stock Item " + Date.now(),
      unit: "kg",
      branch_id: branchA,
      quantity: 10,
      min_quantity: 2,
    });
  expect(item.status).toBe(201);
  itemId = item.body.item.id;
});

afterAll(async () => {
  if (itemId) {
    await pool.query("DELETE FROM inventory_transactions WHERE inventory_item_id = $1", [itemId]);
    await pool.query("DELETE FROM inventory_count_items WHERE inventory_item_id = $1", [itemId]);
    await pool.query("DELETE FROM inventory_transfer_items WHERE inventory_item_id = $1", [itemId]);
  }
  if (branchA || branchB) {
    const ids = [branchA, branchB].filter(Boolean);
    await pool.query("DELETE FROM inventory_counts WHERE branch_id = ANY($1::uuid[])", [ids]);
    await pool.query("DELETE FROM inventory_transfers WHERE from_branch_id = ANY($1::uuid[]) OR to_branch_id = ANY($1::uuid[])", [ids]);
  }
  const orderIds = [payOrderId, splitOrderId, confirmOrderId].filter(Boolean);
  if (orderIds.length > 0) {
    // order_status_log is append-only, so lift its guard only to remove the
    // rows this test created and free the foreign key on orders.
    await adminPool.query("ALTER TABLE order_status_log DISABLE TRIGGER trg_order_status_log_immutable");
    try {
      for (const oid of orderIds) {
        await pool.query("DELETE FROM payments WHERE order_id = $1", [oid]);
        await pool.query("DELETE FROM order_items WHERE order_id = $1", [oid]);
        await pool.query("DELETE FROM order_status_log WHERE order_id = $1", [oid]);
        await pool.query("DELETE FROM orders WHERE id = $1", [oid]);
      }
    } finally {
      await adminPool.query("ALTER TABLE order_status_log ENABLE TRIGGER trg_order_status_log_immutable");
    }
  }
  if (payItemId) {
    await pool.query("DELETE FROM inventory_transactions WHERE inventory_item_id = $1", [payItemId]);
    await pool.query("DELETE FROM inventory_usage WHERE inventory_item_id = $1", [payItemId]);
  }
  if (payMenuItemId) {
    await pool.query("DELETE FROM order_items WHERE menu_item_id = $1", [payMenuItemId]);
    await pool.query("DELETE FROM inventory_usage WHERE menu_item_id = $1", [payMenuItemId]);
    await pool.query("DELETE FROM menu_items WHERE id = $1", [payMenuItemId]);
  }
  if (payCategoryId) {
    await pool.query("DELETE FROM categories WHERE id = $1", [payCategoryId]);
  }
  if (payItemId) {
    await pool.query("DELETE FROM inventory_items WHERE id = $1", [payItemId]);
  }
  if (itemId) {
    await pool.query("DELETE FROM inventory_items WHERE id = $1", [itemId]);
  }
  if (branchA || branchB) {
    await pool.query("DELETE FROM branches WHERE id = ANY($1::uuid[])", [[branchA, branchB].filter(Boolean)]);
  }
  await pool.end();
});

describe("inventory stock phase 2", () => {
  it("creates the shared item with an opening movement on its branch", async () => {
    const stock = await pool.query(
      "SELECT quantity, min_quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2",
      [itemId, branchA]
    );
    expect(Number(stock.rows[0].quantity)).toBe(10);
    expect(Number(stock.rows[0].min_quantity)).toBe(2);

    const tx = await pool.query(
      "SELECT type, qty_change, branch_id FROM inventory_transactions WHERE inventory_item_id = $1",
      [itemId]
    );
    expect(tx.rows).toHaveLength(1);
    expect(tx.rows[0]).toMatchObject({ type: "opening", branch_id: branchA });
    expect(Number(tx.rows[0].qty_change)).toBe(10);
  });

  it("uses the movement type as direction and keeps adjustment signed", async () => {
    const waste = await request(app)
      .post("/api/inventory/transactions")
      .set(auth())
      .send({ inventory_item_id: itemId, type: "waste", qty_change: 2, branch_id: branchA });
    expect(waste.status).toBe(201);
    expect(Number(waste.body.transaction.qty_change)).toBe(-2);
    expect(Number(waste.body.transaction.qty_after)).toBe(8);
    expect(waste.body.transaction.branch_id).toBe(branchA);

    const purchase = await request(app)
      .post("/api/inventory/transactions")
      .set(auth())
      .send({ inventory_item_id: itemId, type: "purchase", qty_change: -3, branch_id: branchA });
    expect(purchase.status).toBe(201);
    expect(Number(purchase.body.transaction.qty_change)).toBe(3);
    expect(Number(purchase.body.transaction.qty_after)).toBe(11);

    const adjustment = await request(app)
      .post("/api/inventory/transactions")
      .set(auth())
      .send({ inventory_item_id: itemId, type: "adjustment", qty_change: -1, branch_id: branchA });
    expect(adjustment.status).toBe(201);
    expect(Number(adjustment.body.transaction.qty_change)).toBe(-1);
    expect(Number(adjustment.body.transaction.qty_after)).toBe(10);
  });

  it("rejects a second opening balance for the same item and branch", async () => {
    const res = await request(app)
      .post("/api/inventory/transactions")
      .set(auth())
      .send({ inventory_item_id: itemId, type: "opening", qty_change: 2, branch_id: branchA });
    expect(res.status).toBe(409);
  });

  it("rejects waste larger than the branch balance and an invalid branch", async () => {
    const tooMuch = await request(app)
      .post("/api/inventory/transactions")
      .set(auth())
      .send({ inventory_item_id: itemId, type: "waste", qty_change: 999, branch_id: branchA });
    expect(tooMuch.status).toBe(409);
    expect(tooMuch.body.error.code).toBe("insufficient_stock");

    const badBranch = await request(app)
      .post("/api/inventory/transactions")
      .set(auth())
      .send({ inventory_item_id: itemId, type: "waste", qty_change: 1, branch_id: "00000000-0000-0000-0000-0000000000ff" });
    expect(badBranch.status).toBe(400);
  });

  it("keeps stock isolated per branch and sets the minimum per branch", async () => {
    const opening = await request(app)
      .post("/api/inventory/transactions")
      .set(auth())
      .send({ inventory_item_id: itemId, type: "opening", qty_change: 5, branch_id: branchB });
    expect(opening.status).toBe(201);
    expect(Number(opening.body.transaction.qty_after)).toBe(5);

    const listA = await request(app).get(`/api/inventory?branch_id=${branchA}`).set(auth());
    const listB = await request(app).get(`/api/inventory?branch_id=${branchB}`).set(auth());
    const listAll = await request(app).get("/api/inventory?limit=500").set(auth());
    expect(Number(listA.body.items.find((i) => i.id === itemId).current_stock)).toBe(10);
    expect(Number(listB.body.items.find((i) => i.id === itemId).current_stock)).toBe(5);
    expect(Number(listAll.body.items.find((i) => i.id === itemId).current_stock)).toBe(15);

    const setMin = await request(app)
      .patch("/api/inventory/stock")
      .set(auth())
      .send({ inventory_item_id: itemId, branch_id: branchB, min_quantity: 7 });
    expect(setMin.status).toBe(200);
    expect(Number(setMin.body.stock.minimum_stock)).toBe(7);

    const alertsB = await request(app).get(`/api/inventory/alerts?branch_id=${branchB}`).set(auth());
    const alertsA = await request(app).get(`/api/inventory/alerts?branch_id=${branchA}`).set(auth());
    expect(alertsB.body.alerts.some((a) => a.id === itemId)).toBe(true);
    expect(alertsA.body.alerts.some((a) => a.id === itemId)).toBe(false);
  });

  it("transfers stock with two movements linked to the transfer", async () => {
    const res = await request(app)
      .post("/api/inventory/transfers")
      .set(auth())
      .send({ from_branch_id: branchA, to_branch_id: branchB, items: [{ inventory_item_id: itemId, quantity: 2 }] });
    expect(res.status).toBe(201);
    expect(res.body.transfer.status).toBe("completed");
    expect(res.body.items[0].to_inventory_item_id).toBe(itemId);

    const stockA = await pool.query(
      "SELECT quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2",
      [itemId, branchA]
    );
    const stockB = await pool.query(
      "SELECT quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2",
      [itemId, branchB]
    );
    expect(Number(stockA.rows[0].quantity)).toBe(8);
    expect(Number(stockB.rows[0].quantity)).toBe(7);

    const total = await pool.query("SELECT quantity FROM inventory_items WHERE id = $1", [itemId]);
    expect(Number(total.rows[0].quantity)).toBe(15);

    const moves = await pool.query(
      `SELECT branch_id, qty_change FROM inventory_transactions
        WHERE transfer_id = $1 ORDER BY qty_change`,
      [res.body.transfer.id]
    );
    expect(moves.rows).toHaveLength(2);
    expect(moves.rows.map((m) => [m.branch_id, Number(m.qty_change)])).toEqual([
      [branchA, -2],
      [branchB, 2],
    ]);
  });

  it("posts a count sheet and applies the difference immediately", async () => {
    const create = await request(app)
      .post("/api/inventory/counts")
      .set(auth())
      .send({ branch_id: branchA });
    expect(create.status).toBe(201);
    expect(create.body.count.status).toBe("draft");
    const countId = create.body.count.id;
    const line = create.body.items.find((i) => i.inventory_item_id === itemId);
    expect(Number(line.book_quantity)).toBe(8);

    const patch = await request(app)
      .patch(`/api/inventory/counts/${countId}`)
      .set(auth())
      .send({ items: [{ id: line.id, actual_quantity: 7.5 }] });
    expect(patch.status).toBe(200);
    expect(Number(patch.body.items.find((i) => i.id === line.id).difference)).toBe(-0.5);

    const post = await request(app).post(`/api/inventory/counts/${countId}/post`).set(auth());
    expect(post.status).toBe(200);
    expect(post.body.count.status).toBe("posted");

    const stockA = await pool.query(
      "SELECT quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2",
      [itemId, branchA]
    );
    expect(Number(stockA.rows[0].quantity)).toBe(7.5);

    const tx = await pool.query(
      "SELECT type, qty_change, count_id, branch_id FROM inventory_transactions WHERE count_id = $1",
      [countId]
    );
    expect(tx.rows).toHaveLength(1);
    expect(tx.rows[0]).toMatchObject({ type: "count", count_id: countId, branch_id: branchA });
    expect(Number(tx.rows[0].qty_change)).toBe(-0.5);

    const again = await request(app).post(`/api/inventory/counts/${countId}/post`).set(auth());
    expect(again.status).toBe(409);
  });

  it("deducts a payment from the order branch stock in inventory_stock", async () => {
    const stamp = Date.now();
    const created = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({ name: "Pay Stock Item " + stamp, unit: "kg", branch_id: branchA, quantity: 20, min_quantity: 1 });
    expect(created.status).toBe(201);
    payItemId = created.body.item.id;

    const openingB = await request(app)
      .post("/api/inventory/transactions")
      .set(auth())
      .send({ inventory_item_id: payItemId, type: "opening", qty_change: 10, branch_id: branchB });
    expect(openingB.status).toBe(201);

    const category = await pool.query(
      "INSERT INTO categories (restaurant_id, name) VALUES ($1, $2) RETURNING id",
      [RESTAURANT_ID, "Pay Test Category " + stamp]
    );
    payCategoryId = category.rows[0].id;
    const menuItem = await pool.query(
      `INSERT INTO menu_items (restaurant_id, category_id, name, price)
       VALUES ($1, $2, $3, 10) RETURNING id`,
      [RESTAURANT_ID, payCategoryId, "Pay Test Dish " + stamp]
    );
    payMenuItemId = menuItem.rows[0].id;
    await pool.query(
      `INSERT INTO inventory_usage (restaurant_id, menu_item_id, inventory_item_id, qty_per_unit)
       VALUES ($1, $2, $3, 2)`,
      [RESTAURANT_ID, payMenuItemId, payItemId]
    );

    // Create the order on branchA without confirming it, so the confirm
    // trigger has not deducted yet and the payment path owns the deduction.
    const order = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({
        order_type: "takeaway",
        branch_id: branchA,
        items: [{ menu_item_id: payMenuItemId, quantity: 3, unit_price: 10 }],
      });
    expect(order.status).toBe(201);
    payOrderId = order.body.order.id;

    const pay = await request(app)
      .post(`/api/orders/${payOrderId}/payments`)
      .set(auth())
      .send({ amount: 10, payment_method: "cash" });
    expect(pay.status).toBe(200);

    const stockA = await pool.query(
      "SELECT quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2",
      [payItemId, branchA]
    );
    const stockB = await pool.query(
      "SELECT quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2",
      [payItemId, branchB]
    );
    // 3 units x 2 kg = 6 kg taken from the order branch only.
    expect(Number(stockA.rows[0].quantity)).toBe(14);
    expect(Number(stockB.rows[0].quantity)).toBe(10);

    const total = await pool.query("SELECT quantity FROM inventory_items WHERE id = $1", [payItemId]);
    expect(Number(total.rows[0].quantity)).toBe(24);

    const usage = await pool.query(
      "SELECT type, qty_change, qty_after, branch_id FROM inventory_transactions WHERE order_id = $1",
      [payOrderId]
    );
    expect(usage.rows).toHaveLength(1);
    expect(usage.rows[0]).toMatchObject({ type: "usage", branch_id: branchA });
    expect(Number(usage.rows[0].qty_change)).toBe(-6);
    expect(Number(usage.rows[0].qty_after)).toBe(14);
  });

  it("does not deduct stock twice when a payment is resent or paid in two parts", async () => {
    // Stock on branchA is 14 at this point (20 - 6 from the test above).
    const order = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({
        order_type: "takeaway",
        branch_id: branchA,
        items: [{ menu_item_id: payMenuItemId, quantity: 2, unit_price: 10 }],
      });
    expect(order.status).toBe(201);
    splitOrderId = order.body.order.id;

    const key = "split-pay-1-" + Date.now();
    const first = await request(app)
      .post(`/api/orders/${splitOrderId}/payments`)
      .set(auth())
      .send({ amount: 10, payment_method: "cash", idempotency_key: key });
    expect(first.status).toBe(200);

    const stockAfterFirst = await pool.query(
      "SELECT quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2",
      [payItemId, branchA]
    );
    // 2 units x 2 kg = 4 kg taken once.
    expect(Number(stockAfterFirst.rows[0].quantity)).toBe(10);

    // Resending the exact same payment must not deduct again.
    const resend = await request(app)
      .post(`/api/orders/${splitOrderId}/payments`)
      .set(auth())
      .send({ amount: 10, payment_method: "cash", idempotency_key: key });
    expect(resend.status).toBe(200);
    expect(resend.body.message).toMatch(/idempotent/i);

    // A second payment for the rest of the order must not deduct again either.
    const second = await request(app)
      .post(`/api/orders/${splitOrderId}/payments`)
      .set(auth())
      .send({ amount: 10, payment_method: "cash", idempotency_key: key + "-b" });
    expect(second.status).toBe(200);

    const stockAfterSplit = await pool.query(
      "SELECT quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2",
      [payItemId, branchA]
    );
    expect(Number(stockAfterSplit.rows[0].quantity)).toBe(10);

    const total = await pool.query("SELECT quantity FROM inventory_items WHERE id = $1", [payItemId]);
    expect(Number(total.rows[0].quantity)).toBe(20);

    const usage = await pool.query(
      "SELECT type, qty_change, branch_id FROM inventory_transactions WHERE order_id = $1",
      [splitOrderId]
    );
    expect(usage.rows).toHaveLength(1);
    expect(usage.rows[0]).toMatchObject({ type: "usage", branch_id: branchA });
    expect(Number(usage.rows[0].qty_change)).toBe(-4);
  });

  it("does not deduct stock again on payment when the order was already confirmed", async () => {
    // Stock on branchA is 10 at this point.
    const order = await request(app)
      .post("/api/orders")
      .set(auth())
      .send({
        order_type: "takeaway",
        branch_id: branchA,
        items: [{ menu_item_id: payMenuItemId, quantity: 2, unit_price: 10 }],
      });
    expect(order.status).toBe(201);
    confirmOrderId = order.body.order.id;

    // Confirming moves pending -> confirmed, so the DB trigger deducts 4 kg once.
    const confirm = await request(app)
      .patch(`/api/orders/${confirmOrderId}/status`)
      .set(auth())
      .send({ status: "confirmed" });
    expect(confirm.status).toBe(200);

    const stockAfterConfirm = await pool.query(
      "SELECT quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2",
      [payItemId, branchA]
    );
    expect(Number(stockAfterConfirm.rows[0].quantity)).toBe(6);

    // Paying the confirmed order must not deduct the same stock again.
    const pay = await request(app)
      .post(`/api/orders/${confirmOrderId}/payments`)
      .set(auth())
      .send({ amount: 20, payment_method: "cash" });
    expect(pay.status).toBe(200);

    const stockAfterPay = await pool.query(
      "SELECT quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2",
      [payItemId, branchA]
    );
    expect(Number(stockAfterPay.rows[0].quantity)).toBe(6);

    const total = await pool.query("SELECT quantity FROM inventory_items WHERE id = $1", [payItemId]);
    expect(Number(total.rows[0].quantity)).toBe(16);

    const usage = await pool.query(
      "SELECT type, qty_change, branch_id FROM inventory_transactions WHERE order_id = $1",
      [confirmOrderId]
    );
    expect(usage.rows).toHaveLength(1);
    expect(usage.rows[0]).toMatchObject({ type: "usage", branch_id: branchA });
    expect(Number(usage.rows[0].qty_change)).toBe(-4);
  });
});

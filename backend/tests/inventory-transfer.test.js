"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let token;
let branchA;
let branchB;
let itemId;

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;

  const a = await request(app)
    .post("/api/branches")
    .set({ Authorization: `Bearer ${token}` })
    .send({ name: "Transfer A " + Date.now() });
  const b = await request(app)
    .post("/api/branches")
    .set({ Authorization: `Bearer ${token}` })
    .send({ name: "Transfer B " + Date.now() });
  expect(a.status).toBe(201);
  expect(b.status).toBe(201);
  branchA = a.body.branch.id;
  branchB = b.body.branch.id;

  const item = await pool.query(
    "INSERT INTO inventory_items (restaurant_id, name, unit, quantity, branch_id) VALUES ($1,$2,$3,$4,$5) RETURNING id",
    ["a0000000-0000-0000-0000-000000000001", "Transfer Flour", "kg", 10, branchA]
  );
  itemId = item.rows[0].id;
});

afterAll(async () => {
  await pool.query(
    "DELETE FROM inventory_transactions WHERE inventory_item_id IN (SELECT id FROM inventory_items WHERE name = 'Transfer Flour')"
  );
  await pool.query(
    "DELETE FROM inventory_counts WHERE restaurant_id = 'a0000000-0000-0000-0000-000000000001' AND notes = 'transfer test'"
  );
  await pool.query(
    "DELETE FROM inventory_transfer_items WHERE transfer_id IN (SELECT id FROM inventory_transfers WHERE restaurant_id = 'a0000000-0000-0000-0000-000000000001')"
  );
  await pool.query(
    "DELETE FROM inventory_transfers WHERE restaurant_id = 'a0000000-0000-0000-0000-000000000001'"
  );
  await pool.query("DELETE FROM inventory_stock WHERE inventory_item_id IN (SELECT id FROM inventory_items WHERE name = 'Transfer Flour')");
  await pool.query("DELETE FROM inventory_items WHERE name = 'Transfer Flour'");
  await pool.query("DELETE FROM branches WHERE id IN ($1, $2)", [branchA, branchB]);
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

describe("inventory transfers", () => {
  it("rejects missing branches", async () => {
    const res = await request(app)
      .post("/api/inventory/transfers")
      .set(auth())
      .send({ items: [{ inventory_item_id: itemId, quantity: 1 }] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });

  it("rejects same source and destination branch", async () => {
    const res = await request(app)
      .post("/api/inventory/transfers")
      .set(auth())
      .send({ from_branch_id: branchA, to_branch_id: branchA, items: [{ inventory_item_id: itemId, quantity: 1 }] });
    expect(res.status).toBe(400);
  });

  it("rejects insufficient stock", async () => {
    const res = await request(app)
      .post("/api/inventory/transfers")
      .set(auth())
      .send({ from_branch_id: branchA, to_branch_id: branchB, items: [{ inventory_item_id: itemId, quantity: 999 }] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });

  it("creates an immediate transfer with detailed response", async () => {
    const res = await request(app)
      .post("/api/inventory/transfers")
      .set(auth())
      .send({ from_branch_id: branchA, to_branch_id: branchB, items: [{ inventory_item_id: itemId, quantity: 2 }] });
    expect(res.status).toBe(201);
    expect(res.body.transfer.status).toBe("completed");
    expect(res.body.transfer.from_branch_id).toBe(branchA);
    expect(res.body.transfer.to_branch_id).toBe(branchB);
    expect(res.body.item_count).toBe(1);
    expect(res.body.items[0].to_inventory_item_id).toBe(itemId);

    // The item is shared: its total does not change, stock moves by branch.
    const src = await pool.query("SELECT quantity FROM inventory_items WHERE id = $1", [itemId]);
    expect(Number(src.rows[0].quantity)).toBe(10);
    const stockA = await pool.query(
      "SELECT quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2",
      [itemId, branchA]
    );
    const stockB = await pool.query(
      "SELECT quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2",
      [itemId, branchB]
    );
    expect(Number(stockA.rows[0].quantity)).toBe(8);
    expect(Number(stockB.rows[0].quantity)).toBe(2);

    const moves = await pool.query(
      "SELECT branch_id, qty_change FROM inventory_transactions WHERE transfer_id = $1 ORDER BY qty_change",
      [res.body.transfer.id]
    );
    expect(moves.rows).toHaveLength(2);
    expect(moves.rows.map((m) => [m.branch_id, Number(m.qty_change)])).toEqual([
      [branchA, -2],
      [branchB, 2],
    ]);

    const listB = await request(app).get(`/api/inventory?branch_id=${branchB}`).set(auth());
    expect(listB.status).toBe(200);
    expect(listB.body.items.some((i) => i.id === itemId && Number(i.current_stock) === 2)).toBe(true);
  });

  it("creates an in-transit transfer without moving stock until receive", async () => {
    const create = await request(app)
      .post("/api/inventory/transfers")
      .set(auth())
      .send({ from_branch_id: branchA, to_branch_id: branchB, status: "in_transit", items: [{ inventory_item_id: itemId, quantity: 1 }] });
    expect(create.status).toBe(201);
    expect(create.body.transfer.status).toBe("in_transit");

    const before = await pool.query(
      "SELECT quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2",
      [itemId, branchA]
    );
    expect(Number(before.rows[0].quantity)).toBe(8);

    const receive = await request(app)
      .post(`/api/inventory/transfers/${create.body.transfer.id}/receive`)
      .set(auth());
    expect(receive.status).toBe(200);

    const afterA = await pool.query(
      "SELECT quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2",
      [itemId, branchA]
    );
    const afterB = await pool.query(
      "SELECT quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2",
      [itemId, branchB]
    );
    expect(Number(afterA.rows[0].quantity)).toBe(7);
    expect(Number(afterB.rows[0].quantity)).toBe(3);

    const detail = await request(app)
      .get(`/api/inventory/transfers/${create.body.transfer.id}`)
      .set(auth());
    expect(detail.status).toBe(200);
    expect(detail.body.transfer.status).toBe("completed");
  });

  it("cancels an in-transit transfer", async () => {
    const create = await request(app)
      .post("/api/inventory/transfers")
      .set(auth())
      .send({ from_branch_id: branchA, to_branch_id: branchB, status: "in_transit", items: [{ inventory_item_id: itemId, quantity: 1 }] });
    expect(create.status).toBe(201);

    const cancel = await request(app)
      .post(`/api/inventory/transfers/${create.body.transfer.id}/cancel`)
      .set(auth());
    expect(cancel.status).toBe(200);
    expect(cancel.body.transfer.status).toBe("cancelled");

    const again = await request(app)
      .post(`/api/inventory/transfers/${create.body.transfer.id}/cancel`)
      .set(auth());
    expect(again.status).toBe(200);
  });

  it("cannot cancel a completed transfer", async () => {
    const create = await request(app)
      .post("/api/inventory/transfers")
      .set(auth())
      .send({ from_branch_id: branchA, to_branch_id: branchB, items: [{ inventory_item_id: itemId, quantity: 1 }] });
    expect(create.status).toBe(201);

    const cancel = await request(app)
      .post(`/api/inventory/transfers/${create.body.transfer.id}/cancel`)
      .set(auth());
    expect(cancel.status).toBe(409);
  });

  it("rejects a foreign or unknown branch", async () => {
    const res = await request(app)
      .post("/api/inventory/transfers")
      .set(auth())
      .send({ from_branch_id: "00000000-0000-0000-0000-0000000000ff", to_branch_id: branchB, items: [{ inventory_item_id: itemId, quantity: 1 }] });
    expect(res.status).toBe(400);
  });
});
"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let token;
let itemId;
let menuItemId;
let modifierId;

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;

  const m = await pool.query("SELECT id FROM menu_items WHERE id = 'c0000000-0000-0000-0000-000000000001'");
  menuItemId = m.rows[0].id;
  const mod = await pool.query("SELECT id FROM modifiers ORDER BY id LIMIT 1");
  modifierId = mod.rows[0].id;

  const item = await pool.query(
    "INSERT INTO inventory_items (restaurant_id, name, unit, quantity, min_quantity) VALUES ($1,$2,$3,$4,$5) RETURNING id",
    ["a0000000-0000-0000-0000-000000000001", "Test Flour", "kg", 10, 2]
  );
  itemId = item.rows[0].id;
});

afterAll(async () => {
  await pool.query("DELETE FROM inventory_transactions WHERE inventory_item_id = $1", [itemId]);
  await pool.query("DELETE FROM inventory_usage WHERE inventory_item_id = $1", [itemId]);
  await pool.query("DELETE FROM inventory_items WHERE id = $1", [itemId]);
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

describe("inventory transactions", () => {
  it("records a purchase and updates stock", async () => {
    const res = await request(app)
      .post("/api/inventory/transactions")
      .set(auth())
      .send({ inventory_item_id: itemId, type: "purchase", qty_change: 5, unit_cost: 2.5, note: "restock" });
    expect(res.status).toBe(201);
    expect(res.body.transaction.qty_change).toBe("5.000");
    expect(Number(res.body.transaction.qty_after)).toBe(15);

    const item = await pool.query("SELECT quantity FROM inventory_items WHERE id = $1", [itemId]);
    expect(Number(item.rows[0].quantity)).toBe(15);
  });

  it("lists transactions filtered by item", async () => {
    const res = await request(app)
      .get(`/api/inventory/transactions?item_id=${itemId}`)
      .set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.transactions)).toBe(true);
    expect(res.body.transactions.length).toBeGreaterThanOrEqual(1);
  });

  it("rejects invalid type", async () => {
    const res = await request(app)
      .post("/api/inventory/transactions")
      .set(auth())
      .send({ inventory_item_id: itemId, type: "nope", qty_change: 1 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });

  it("rejects invalid uuid", async () => {
    const res = await request(app)
      .post("/api/inventory/transactions")
      .set(auth())
      .send({ inventory_item_id: "not-a-uuid", type: "purchase", qty_change: 1 });
    expect(res.status).toBe(400);
  });

  it("returns 404 for unknown item", async () => {
    const res = await request(app)
      .post("/api/inventory/transactions")
      .set(auth())
      .send({ inventory_item_id: "00000000-0000-0000-0000-000000000000", type: "purchase", qty_change: 1 });
    expect(res.status).toBe(404);
  });

  it("is idempotent with key", async () => {
    const key = "inv-idem-" + Date.now();
    const payload = { inventory_item_id: itemId, type: "purchase", qty_change: 1, idempotency_key: key };
    const r1 = await request(app).post("/api/inventory/transactions").set(auth()).send(payload);
    const r2 = await request(app).post("/api/inventory/transactions").set(auth()).send(payload);
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(200);
    expect(r2.body.message).toMatch(/idempotent/i);
    expect(r1.body.transaction.id).toBe(r2.body.transaction.id);
  });

  it("does not double-count stock on repeated idempotent posts", async () => {
    const key = "inv-stock-" + Date.now();
    const before = await pool.query("SELECT quantity FROM inventory_items WHERE id = $1", [itemId]);
    const beforeQty = Number(before.rows[0].quantity);

    const payload = { inventory_item_id: itemId, type: "purchase", qty_change: 2, idempotency_key: key };
    const r1 = await request(app).post("/api/inventory/transactions").set(auth()).send(payload);
    expect(r1.status).toBe(201);

    const afterFirst = await pool.query("SELECT quantity FROM inventory_items WHERE id = $1", [itemId]);
    expect(Number(afterFirst.rows[0].quantity)).toBe(beforeQty + 2);

    const r2 = await request(app).post("/api/inventory/transactions").set(auth()).send(payload);
    expect(r2.status).toBe(200);
    expect(r2.body.message).toMatch(/idempotent/i);

    const afterSecond = await pool.query("SELECT quantity FROM inventory_items WHERE id = $1", [itemId]);
    expect(Number(afterSecond.rows[0].quantity)).toBe(beforeQty + 2);
  });

  it("rejects zero qty_change", async () => {
    const res = await request(app)
      .post("/api/inventory/transactions")
      .set(auth())
      .send({ inventory_item_id: itemId, type: "purchase", qty_change: 0 });
    expect(res.status).toBe(400);
  });
});

describe("inventory usage", () => {
  let usageId;

  it("creates a usage mapping for a menu item", async () => {
    const res = await request(app)
      .post("/api/inventory/usage")
      .set(auth())
      .send({ menu_item_id: menuItemId, inventory_item_id: itemId, qty_per_unit: 0.5 });
    expect(res.status).toBe(201);
    usageId = res.body.usage.id;
  });

  it("lists usage mappings", async () => {
    const res = await request(app)
      .get(`/api/inventory/usage?menu_item_id=${menuItemId}`)
      .set(auth());
    expect(res.status).toBe(200);
    expect(res.body.usage.length).toBeGreaterThanOrEqual(1);
  });

  it("rejects duplicate usage mapping", async () => {
    const res = await request(app)
      .post("/api/inventory/usage")
      .set(auth())
      .send({ menu_item_id: menuItemId, inventory_item_id: itemId, qty_per_unit: 0.5 });
    expect(res.status).toBe(409);
  });

  it("creates a usage mapping for a modifier", async () => {
    const res = await request(app)
      .post("/api/inventory/usage")
      .set(auth())
      .send({ modifier_id: modifierId, inventory_item_id: itemId, qty_per_unit: 0.25 });
    expect(res.status).toBe(201);
    // clean up immediately
    await request(app).delete(`/api/inventory/usage/${res.body.usage.id}`).set(auth());
  });

  it("returns 404 for unknown menu item", async () => {
    const res = await request(app)
      .post("/api/inventory/usage")
      .set(auth())
      .send({ menu_item_id: "00000000-0000-0000-0000-000000000000", inventory_item_id: itemId, qty_per_unit: 0.5 });
    expect(res.status).toBe(404);
  });

  it("validates qty_per_unit", async () => {
    const res = await request(app)
      .post("/api/inventory/usage")
      .set(auth())
      .send({ menu_item_id: menuItemId, inventory_item_id: itemId, qty_per_unit: 0 });
    expect(res.status).toBe(400);
  });

  it("requires menu_item_id or modifier_id", async () => {
    const res = await request(app)
      .post("/api/inventory/usage")
      .set(auth())
      .send({ inventory_item_id: itemId, qty_per_unit: 0.5 });
    expect(res.status).toBe(400);
  });

  it("deletes a usage mapping", async () => {
    const res = await request(app)
      .delete(`/api/inventory/usage/${usageId}`)
      .set(auth());
    expect(res.status).toBe(200);
  });

  it("returns 404 deleting unknown usage", async () => {
    const res = await request(app)
      .delete("/api/inventory/usage/00000000-0000-0000-0000-000000000000")
      .set(auth());
    expect(res.status).toBe(404);
  });
});

describe("inventory auth", () => {
  it("requires token", async () => {
    const res = await request(app).get("/api/inventory/transactions");
    expect(res.status).toBe(401);
  });
});

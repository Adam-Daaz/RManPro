"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let token;
let itemId;

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app).post("/api/auth/login").send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;

  const item = await pool.query(
    "INSERT INTO inventory_items (restaurant_id, name, unit, quantity, min_quantity, reorder_point, reorder_qty, expiry_date, batch_no) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id",
    ["a0000000-0000-0000-0000-000000000001", "Test Sugar", "kg", 1, 2, 3, 5, "2026-12-31", "BATCH-X"]
  );
  itemId = item.rows[0].id;
});

afterAll(async () => {
  await pool.query("DELETE FROM inventory_transactions WHERE inventory_item_id = $1", [itemId]);
  await pool.query("DELETE FROM purchase_order_items WHERE inventory_item_id = $1", [itemId]);
  await pool.query("DELETE FROM purchase_orders WHERE restaurant_id = $1", ["a0000000-0000-0000-0000-000000000001"]);
  await pool.query("DELETE FROM inventory_items WHERE id = $1", [itemId]);
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

describe("inventory m10", () => {
  it("lists expiring items", async () => {
    const res = await request(app).get("/api/inventory/expiring?days=30").set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.items)).toBe(true);
  });

  it("lists reorder items", async () => {
    const res = await request(app).get("/api/inventory/reorder").set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.items)).toBe(true);
    expect(res.body.items.some((i) => i.id === itemId)).toBe(true);
  });

  it("creates and receives a purchase order", async () => {
    const create = await request(app)
      .post("/api/inventory/purchase-orders")
      .set(auth())
      .send({ supplier: "Acme", items: [{ inventory_item_id: itemId, quantity: 4, unit_cost: 1.5, expiry_date: "2027-06-01", batch_no: "B2" }] });
    expect(create.status).toBe(201);
    const poId = create.body.purchase_order.id;

    const detail = await request(app).get(`/api/inventory/purchase-orders/${poId}`).set(auth());
    expect(detail.status).toBe(200);
    expect(Array.isArray(detail.body.items)).toBe(true);
    const poiId = detail.body.items[0].id;

    const recv = await request(app)
      .post(`/api/inventory/purchase-orders/${poId}/receive`)
      .set(auth())
      .send({ items: [{ purchase_order_item_id: poiId, received_quantity: 4 }] });
    expect(recv.status).toBe(200);

    const item = await pool.query("SELECT quantity, batch_no, expiry_date FROM inventory_items WHERE id = $1", [itemId]);
    expect(Number(item.rows[0].quantity)).toBe(5);
    expect(item.rows[0].batch_no).toBe("B2");
  });
});
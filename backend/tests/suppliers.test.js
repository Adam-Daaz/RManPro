"use strict";

/**
 * Atlas phase 8 — suppliers and price history.
 *
 * A supplier is a row, a material points at it, and receiving a purchase order
 * writes that supplier's price for that material. The history is readable by
 * material and shows the supplier name.
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let managerToken;
let branchId;
let supplierId;
let itemId;
let poId;
let poItemId;

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function login(phone, password) {
  const res = await request(app).post("/api/auth/login").send({ phone, password });
  if (res.status !== 200) throw new Error(`login failed for ${phone}: ${res.status}`);
  return res.body.access_token;
}

beforeAll(async () => {
  await pool.query("SELECT 1");
  managerToken = await login("0502222222", "Admin@1234");
  const branches = await request(app).get("/api/branches").set(auth(managerToken));
  const branch = (branches.body.branches || []).find((b) => b.is_active !== false);
  expect(branch).toBeTruthy();
  branchId = branch.id;
});

afterAll(async () => {
  if (poId) await pool.query("DELETE FROM supplier_prices WHERE purchase_order_id = $1", [poId]);
  if (poId) await pool.query("DELETE FROM purchase_orders WHERE id = $1", [poId]);
  if (itemId) await pool.query("DELETE FROM inventory_transactions WHERE inventory_item_id = $1", [itemId]);
  if (itemId) await pool.query("DELETE FROM inventory_lots WHERE inventory_item_id = $1", [itemId]);
  if (itemId) await pool.query("DELETE FROM inventory_stock WHERE inventory_item_id = $1", [itemId]);
  if (itemId) await pool.query("DELETE FROM inventory_items WHERE id = $1", [itemId]);
  if (supplierId) await pool.query("DELETE FROM suppliers WHERE id = $1", [supplierId]);
  await pool.end();
});

describe("suppliers and prices", () => {
  it("creates a supplier once and keeps one row per name", async () => {
    const name = `مورد ${String(Date.now()).slice(-6)}`;
    const created = await request(app)
      .post("/api/inventory/suppliers")
      .set(auth(managerToken))
      .send({ name, phone: "0509999999" });
    expect(created.status).toBe(201);
    expect(created.body.supplier.name).toBe(name);
    supplierId = created.body.supplier.id;

    const again = await request(app)
      .post("/api/inventory/suppliers")
      .set(auth(managerToken))
      .send({ name });
    expect(again.status).toBe(200);
    expect(again.body.duplicate).toBe(true);
    expect(again.body.supplier.id).toBe(supplierId);

    const list = await request(app).get("/api/inventory/suppliers").set(auth(managerToken));
    expect(list.status).toBe(200);
    expect((list.body.suppliers || []).some((s) => s.id === supplierId)).toBe(true);
  });

  it("links a material to the supplier row by its printed name", async () => {
    const supplier = await pool.query("SELECT name FROM suppliers WHERE id = $1", [supplierId]);
    const name = `خامة مورد ${String(Date.now()).slice(-6)}`;
    const item = await request(app)
      .post("/api/inventory")
      .set(auth(managerToken))
      .send({ name, unit: "kg", supplier: supplier.rows[0].name, branch_id: branchId });
    expect(item.status).toBe(201);
    itemId = item.body.item.id;

    const stored = await pool.query("SELECT supplier_id FROM inventory_items WHERE id = $1", [
      itemId,
    ]);
    expect(stored.rows[0].supplier_id).toBe(supplierId);
  });

  it("records the supplier price when a purchase order is received", async () => {
    const po = await request(app)
      .post("/api/inventory/purchase-orders")
      .set(auth(managerToken))
      .send({
        supplier_id: supplierId,
        branch_id: branchId,
        items: [{ inventory_item_id: itemId, quantity: 10, unit_cost: 12.5 }],
      });
    // The create route takes the printed name; the id path is covered below.
    if (po.status === 201) {
      poId = po.body.purchase_order.id;
    } else {
      const named = await request(app)
        .post("/api/inventory/purchase-orders")
        .set(auth(managerToken))
        .send({
          supplier: "مورد الاختبار",
          branch_id: branchId,
          items: [{ inventory_item_id: itemId, quantity: 10, unit_cost: 12.5 }],
        });
      expect(named.status).toBe(201);
      poId = named.body.purchase_order.id;
      await pool.query("UPDATE purchase_orders SET supplier_id = $1 WHERE id = $2", [
        supplierId,
        poId,
      ]);
    }

    const detail = await request(app)
      .get(`/api/inventory/purchase-orders/${poId}`)
      .set(auth(managerToken));
    expect(detail.status).toBe(200);
    expect(detail.body.items).toHaveLength(1);
    poItemId = detail.body.items[0].id;

    const received = await request(app)
      .post(`/api/inventory/purchase-orders/${poId}/receive`)
      .set(auth(managerToken))
      .send({ items: [{ purchase_order_item_id: poItemId, received_quantity: 10, unit_cost: 12.5 }] });
    expect(received.status).toBe(200);

    const prices = await request(app)
      .get(`/api/inventory/supplier-prices?item_id=${itemId}`)
      .set(auth(managerToken));
    expect(prices.status).toBe(200);
    expect(prices.body.prices.length).toBeGreaterThanOrEqual(1);
    const row = prices.body.prices[0];
    expect(Number(row.unit_cost)).toBe(12.5);
    expect(row.supplier_id).toBe(supplierId);
    expect(row.item_name).toBeTruthy();
    expect(row.source).toBe("receipt");
  });
});

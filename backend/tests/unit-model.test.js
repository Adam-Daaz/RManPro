"use strict";

/**
 * Item 11: the unit_cost of an inventory item is the price of one purchase
 * unit. A recipe line is in usage units, so the cost must be divided by the
 * conversion factor (1 kg = 1000 g => 5.00 per kg is 0.005 per g).
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

const RESTAURANT_ID = "a0000000-0000-0000-0000-000000000001";

let token;
let categoryId;

const auth = () => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;
  const cat = await pool.query(
    "SELECT c.id AS category_id FROM categories c JOIN menu_items m ON m.category_id = c.id WHERE c.is_active = TRUE AND c.restaurant_id = $1 LIMIT 1",
    [RESTAURANT_ID]
  );
  categoryId = cat.rows[0].category_id;
});

afterAll(async () => {
  await pool.end();
});

describe("unit cost conversion", () => {
  it("charges the usage unit price, not the purchase unit price", async () => {
    const stamp = Date.now();
    const inv = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({
        name: `Conversion Test ${stamp}`,
        unit: "g",
        quantity: 0,
        unit_cost: 5,
        purchase_unit: "kg",
        conversion_factor: 1000,
      });
    expect(inv.status).toBe(201);
    const inventoryId = inv.body.item.id;

    const dish = await request(app)
      .post("/api/menu/items")
      .set(auth())
      .send({ category_id: categoryId, name: `Conversion Dish ${stamp}`, price: 10 });
    expect(dish.status).toBe(201);
    const menuItemId = dish.body.item.id;

    try {
      const usage = await request(app)
        .post("/api/inventory/usage")
        .set(auth())
        .send({ menu_item_id: menuItemId, inventory_item_id: inventoryId, qty_per_unit: 200 });
      expect(usage.status).toBe(201);

      const menu = await request(app).get("/api/menu").set(auth());
      const found = (menu.body.categories || [])
        .flatMap((category) => category.items || [])
        .find((item) => item.id === menuItemId);
      expect(found).toBeTruthy();
      // 200 g at 5.00 per kg = 1.00
      expect(Number(found.computed_cost)).toBeCloseTo(1, 2);
    } finally {
      await request(app).delete(`/api/menu/items/${menuItemId}`).set(auth());
      await request(app).delete(`/api/inventory/${inventoryId}`).set(auth());
    }
  });

  it("keeps the plain cost when the factor is one", async () => {
    const stamp = Date.now();
    const inv = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({
        name: `No Conversion Test ${stamp}`,
        unit: "pcs",
        quantity: 0,
        unit_cost: 3,
        purchase_unit: "pcs",
        conversion_factor: 1,
      });
    expect(inv.status).toBe(201);
    const inventoryId = inv.body.item.id;

    const dish = await request(app)
      .post("/api/menu/items")
      .set(auth())
      .send({ category_id: categoryId, name: `No Conversion Dish ${stamp}`, price: 10 });
    const menuItemId = dish.body.item.id;

    try {
      await request(app)
        .post("/api/inventory/usage")
        .set(auth())
        .send({ menu_item_id: menuItemId, inventory_item_id: inventoryId, qty_per_unit: 2 });
      const menu = await request(app).get("/api/menu").set(auth());
      const found = (menu.body.categories || [])
        .flatMap((category) => category.items || [])
        .find((item) => item.id === menuItemId);
      expect(Number(found.computed_cost)).toBeCloseTo(6, 2);
    } finally {
      await request(app).delete(`/api/menu/items/${menuItemId}`).set(auth());
      await request(app).delete(`/api/inventory/${inventoryId}`).set(auth());
    }
  });
});

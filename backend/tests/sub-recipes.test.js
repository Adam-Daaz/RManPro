"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

const RESTAURANT = "a0000000-0000-0000-0000-000000000001";
let token;
let categoryId;
let inventoryId;
let parentId;
let childId;

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;

  const cat = await pool.query(
    "SELECT c.id AS category_id FROM categories c JOIN menu_items m ON m.category_id = c.id WHERE c.is_active = TRUE AND c.restaurant_id = $1 LIMIT 1",
    [RESTAURANT]
  );
  categoryId = cat.rows[0].category_id;

  const inv = await pool.query(
    "INSERT INTO inventory_items (restaurant_id, name, unit, quantity, min_quantity, unit_cost) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
    [RESTAURANT, "Sub Recipe Test Ingredient", "kg", 100, 1, 10]
  );
  inventoryId = inv.rows[0].id;

  const parent = await request(app)
    .post("/api/menu/items")
    .set(auth())
    .send({ category_id: categoryId, name: "Sub Recipe Parent Test", price: 50 });
  const child = await request(app)
    .post("/api/menu/items")
    .set(auth())
    .send({ category_id: categoryId, name: "Sub Recipe Child Test", price: 10 });
  parentId = parent.body.item.id;
  childId = child.body.item.id;
});

afterAll(async () => {
  await pool.query(
    "DELETE FROM inventory_usage WHERE inventory_item_id = $1 OR menu_item_id = ANY($2) OR sub_menu_item_id = ANY($2)",
    [inventoryId, [parentId, childId]]
  );
  await pool.query("DELETE FROM inventory_items WHERE id = $1", [inventoryId]);
  await pool.query("DELETE FROM menu_items WHERE id = ANY($1)", [[parentId, childId]]);
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

describe("sub-recipes", () => {
  it("rolls the child cost into the parent", async () => {
    // Child uses 2 kg of a 10.00/kg item => 20.00.
    const childLine = await request(app)
      .post("/api/inventory/usage")
      .set(auth())
      .send({ menu_item_id: childId, inventory_item_id: inventoryId, qty_per_unit: 2 });
    expect(childLine.status).toBe(201);

    // Parent uses 1.5 portions of the child => 30.00.
    const parentLine = await request(app)
      .post("/api/inventory/usage")
      .set(auth())
      .send({ menu_item_id: parentId, sub_menu_item_id: childId, qty_per_unit: 1.5 });
    expect(parentLine.status).toBe(201);

    const menu = await request(app).get("/api/menu").set(auth());
    const dish = menu.body.categories
      .flatMap((c) => c.items)
      .find((i) => i.id === parentId);
    expect(Number(dish.computed_cost)).toBeCloseTo(30, 2);
  });

  it("rejects a cycle", async () => {
    const res = await request(app)
      .post("/api/inventory/usage")
      .set(auth())
      .send({ menu_item_id: childId, sub_menu_item_id: parentId, qty_per_unit: 1 });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/cycle/i);
  });

  it("rejects self-reference", async () => {
    const res = await request(app)
      .post("/api/inventory/usage")
      .set(auth())
      .send({ menu_item_id: parentId, sub_menu_item_id: parentId, qty_per_unit: 1 });
    expect(res.status).toBe(400);
  });

  it("rejects a line with both component types", async () => {
    const res = await request(app)
      .post("/api/inventory/usage")
      .set(auth())
      .send({ menu_item_id: parentId, inventory_item_id: inventoryId, sub_menu_item_id: childId, qty_per_unit: 1 });
    expect(res.status).toBe(400);
  });
});

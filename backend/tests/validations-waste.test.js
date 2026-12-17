"use strict";

const request = require("supertest");
const app = require("../src/app");
const { pool } = require("../src/db/pool");

const RESTAURANT_ID = "a0000000-0000-0000-0000-000000000001";

let token;
let branchId;

beforeAll(async () => {
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  token = login.body.access_token;
  const b = await pool.query(
    "SELECT id FROM branches WHERE restaurant_id = $1 ORDER BY name LIMIT 1",
    [RESTAURANT_ID]
  );
  branchId = b.rows[0].id;
});

const auth = () => ({ Authorization: `Bearer ${token}` });

async function cleanupItem(id) {
  if (!id) return;
  await pool.query("DELETE FROM inventory_transactions WHERE inventory_item_id = $1", [id]);
  await pool.query("DELETE FROM inventory_lots WHERE inventory_item_id = $1", [id]);
  await pool.query("DELETE FROM inventory_stock WHERE inventory_item_id = $1", [id]);
  await pool.query("DELETE FROM inventory_items WHERE id = $1", [id]);
}

async function cleanupRecipe(id) {
  if (!id) return;
  await pool.query("DELETE FROM inventory_usage WHERE menu_item_id = $1 OR sub_menu_item_id = $1", [id]);
  await pool.query("DELETE FROM menu_items WHERE id = $1", [id]);
}

describe("validations and waste report", () => {
  test("duplicate item name returns 409", async () => {
    const suffix = Date.now();
    const r1 = await request(app).post("/api/inventory").set(auth()).send({ name: "DupItem " + suffix, unit: "kg", branch_id: branchId });
    expect(r1.status).toBe(201);
    const id = r1.body.item.id;
    const r2 = await request(app).post("/api/inventory").set(auth()).send({ name: "DupItem " + suffix, unit: "kg", branch_id: branchId });
    expect(r2.status).toBe(409);
    await cleanupItem(id);
  });

  test("duplicate sku returns 409", async () => {
    const suffix = Date.now();
    const sku = "SKU" + suffix;
    const r1 = await request(app).post("/api/inventory").set(auth()).send({ name: "SkuItem1 " + suffix, sku, unit: "kg", branch_id: branchId });
    expect(r1.status).toBe(201);
    const id1 = r1.body.item.id;
    const r2 = await request(app).post("/api/inventory").set(auth()).send({ name: "SkuItem2 " + suffix, sku, unit: "kg", branch_id: branchId });
    expect(r2.status).toBe(409);
    await cleanupItem(id1);
  });

  test("archive item with stock returns 409", async () => {
    const suffix = Date.now();
    const r = await request(app).post("/api/inventory").set(auth()).send({ name: "StockItem " + suffix, unit: "kg", quantity: 5, branch_id: branchId });
    expect(r.status).toBe(201);
    const id = r.body.item.id;
    const arch = await request(app).patch(`/api/inventory/${id}`).set(auth()).send({ status: "archived" });
    expect(arch.status).toBe(409);
    await cleanupItem(id);
  });

  test("archive item used in recipe returns 409", async () => {
    const suffix = Date.now();
    const itemRes = await request(app).post("/api/inventory").set(auth()).send({ name: "UsedItem " + suffix, unit: "kg", branch_id: branchId });
    expect(itemRes.status).toBe(201);
    const itemId = itemRes.body.item.id;
    const recipeRes = await request(app).post("/api/recipes").set(auth()).send({ name: "Recipe " + suffix, recipe_type: "sold", price: 10 });
    expect(recipeRes.status).toBe(201);
    const recipeId = recipeRes.body.recipe.id;
    const link = await request(app).post("/api/inventory/usage").set(auth()).send({ menu_item_id: recipeId, inventory_item_id: itemId, qty_per_unit: 1 });
    expect(link.status).toBe(201);
    const arch = await request(app).patch(`/api/inventory/${itemId}`).set(auth()).send({ status: "archived" });
    expect(arch.status).toBe(409);
    await cleanupRecipe(recipeId);
    await cleanupItem(itemId);
  });

  test("suspend item with stock returns 409", async () => {
    const suffix = Date.now();
    const r = await request(app).post("/api/inventory").set(auth()).send({ name: "SuspStock " + suffix, unit: "kg", quantity: 5, branch_id: branchId });
    expect(r.status).toBe(201);
    const id = r.body.item.id;
    const susp = await request(app).patch(`/api/inventory/${id}`).set(auth()).send({ status: "suspended" });
    expect(susp.status).toBe(409);
    await cleanupItem(id);
  });

  test("suspend item used in recipe returns 409", async () => {
    const suffix = Date.now();
    const itemRes = await request(app).post("/api/inventory").set(auth()).send({ name: "SuspUsed " + suffix, unit: "kg", branch_id: branchId });
    expect(itemRes.status).toBe(201);
    const itemId = itemRes.body.item.id;
    const recipeRes = await request(app).post("/api/recipes").set(auth()).send({ name: "SuspRecipe " + suffix, recipe_type: "sold", price: 10 });
    expect(recipeRes.status).toBe(201);
    const recipeId = recipeRes.body.recipe.id;
    const link = await request(app).post("/api/inventory/usage").set(auth()).send({ menu_item_id: recipeId, inventory_item_id: itemId, qty_per_unit: 1 });
    expect(link.status).toBe(201);
    const susp = await request(app).patch(`/api/inventory/${itemId}`).set(auth()).send({ status: "suspended" });
    expect(susp.status).toBe(409);
    await cleanupRecipe(recipeId);
    await cleanupItem(itemId);
  });

  test("suspend item without stock or recipes succeeds", async () => {
    const suffix = Date.now();
    const r = await request(app).post("/api/inventory").set(auth()).send({ name: "SuspFree " + suffix, unit: "kg", quantity: 0, branch_id: branchId });
    expect(r.status).toBe(201);
    const id = r.body.item.id;
    const susp = await request(app).patch(`/api/inventory/${id}`).set(auth()).send({ status: "suspended" });
    expect(susp.status).toBe(200);
    await cleanupItem(id);
  });

  test("recipe duplicate name returns 409", async () => {
    const suffix = Date.now();
    const r1 = await request(app).post("/api/recipes").set(auth()).send({ name: "DupRecipe " + suffix, recipe_type: "sold", price: 10 });
    expect(r1.status).toBe(201);
    const id = r1.body.recipe.id;
    const r2 = await request(app).post("/api/recipes").set(auth()).send({ name: "DupRecipe " + suffix, recipe_type: "sold", price: 10 });
    expect(r2.status).toBe(409);
    await cleanupRecipe(id);
  });

  test("recipe archive blocked when used as sub-recipe", async () => {
    const suffix = Date.now();
    const parent = await request(app).post("/api/recipes").set(auth()).send({ name: "ParentV " + suffix, recipe_type: "sold", price: 10 });
    expect(parent.status).toBe(201);
    const parentId = parent.body.recipe.id;
    const child = await request(app).post("/api/recipes").set(auth()).send({ name: "ChildV " + suffix, recipe_type: "prep", price: 0 });
    expect(child.status).toBe(201);
    const childId = child.body.recipe.id;
    const link = await request(app).post("/api/inventory/usage").set(auth()).send({ menu_item_id: parentId, sub_menu_item_id: childId, qty_per_unit: 1 });
    expect(link.status).toBe(201);
    const arch = await request(app).patch(`/api/recipes/${childId}`).set(auth()).send({ status: "archived" });
    expect(arch.status).toBe(409);
    await cleanupRecipe(parentId);
    await pool.query("DELETE FROM menu_items WHERE id = $1", [childId]);
  });

  test("yield out of range returns 400", async () => {
    const suffix = Date.now();
    const r = await request(app).post("/api/inventory").set(auth()).send({ name: "YieldItem " + suffix, unit: "kg", yield_pct: 0, branch_id: branchId });
    expect(r.status).toBe(400);
  });

  test("waste report endpoint returns array", async () => {
    const res = await request(app).get("/api/inventory/waste/report").set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.waste)).toBe(true);
  });
});

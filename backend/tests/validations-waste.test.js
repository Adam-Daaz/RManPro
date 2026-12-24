"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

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
  await pool.query("DELETE FROM recipes WHERE id = $1", [id]);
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
    const recipeRes = await request(app).post("/api/recipes").set(auth()).send({ name: "Recipe " + suffix, price: 10, lines: [{ material_id: itemId, qty: 1 }] });
    expect(recipeRes.status).toBe(201);
    const recipeId = recipeRes.body.recipe.id;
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
    const recipeRes = await request(app).post("/api/recipes").set(auth()).send({ name: "SuspRecipe " + suffix, price: 10, lines: [{ material_id: itemId, qty: 1 }] });
    expect(recipeRes.status).toBe(201);
    const recipeId = recipeRes.body.recipe.id;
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
    const r1 = await request(app).post("/api/recipes").set(auth()).send({ name: "DupRecipe " + suffix, price: 10 });
    expect(r1.status).toBe(201);
    const id = r1.body.recipe.id;
    const r2 = await request(app).post("/api/recipes").set(auth()).send({ name: "DupRecipe " + suffix, price: 10 });
    expect(r2.status).toBe(409);
    await cleanupRecipe(id);
  });

  test("recipe archive is allowed when used as sub-recipe and the parent still computes", async () => {
    const suffix = Date.now();
    const child = await request(app).post("/api/recipes").set(auth()).send({ name: "ChildV " + suffix, recipe_type: "prep", price: 0, portion_mode: "count", servings_per_batch: 1 });
    expect(child.status).toBe(201);
    const childId = child.body.recipe.id;
    const parent = await request(app).post("/api/recipes").set(auth()).send({ name: "ParentV " + suffix, price: 10, lines: [{ sub_recipe_id: childId, qty: 1 }] });
    expect(parent.status).toBe(201);
    const parentId = parent.body.recipe.id;
    const arch = await request(app).patch(`/api/recipes/${childId}`).set(auth()).send({ status: "archived" });
    expect(arch.status).toBe(200);
    const parentGet = await request(app).get(`/api/recipes/${parentId}`).set(auth());
    expect(parentGet.status).toBe(200);
    expect(parentGet.body.recipe.used_in.length).toBe(0);
    await cleanupRecipe(parentId);
    await cleanupRecipe(childId);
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

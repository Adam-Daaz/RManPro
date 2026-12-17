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

async function cleanupRecipe(recipeId, itemId) {
  if (recipeId) {
    await pool.query("DELETE FROM inventory_usage WHERE menu_item_id = $1", [recipeId]);
    await pool.query("DELETE FROM menu_items WHERE id = $1", [recipeId]);
  }
  if (itemId) {
    await pool.query("DELETE FROM inventory_transactions WHERE inventory_item_id = $1", [itemId]);
    await pool.query("DELETE FROM inventory_lots WHERE inventory_item_id = $1", [itemId]);
    await pool.query("DELETE FROM inventory_stock WHERE inventory_item_id = $1", [itemId]);
    await pool.query("DELETE FROM inventory_items WHERE id = $1", [itemId]);
  }
}

describe("recipes costing endpoints", () => {
  test("creates recipe, adds ingredient, returns cost", async () => {
    const suffix = Date.now();
    // raw material
    const itemRes = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({ name: "Ing " + suffix, unit: "kg", quantity: 5, unit_cost: 10, conversion_factor: 1, yield_pct: 100, branch_id: branchId });
    expect(itemRes.status).toBe(201);
    const itemId = itemRes.body.item.id;

    // recipe
    const recipeRes = await request(app)
      .post("/api/recipes")
      .set(auth())
      .send({ name: "Dish " + suffix, recipe_type: "sold", price: 50, waste_rate_pct: 10, extra_labor: 2, extra_overhead: 1 });
    expect(recipeRes.status).toBe(201);
    const recipeId = recipeRes.body.recipe.id;

    // add ingredient line (1 kg)
    const lineRes = await request(app)
      .post("/api/inventory/usage")
      .set(auth())
      .send({ menu_item_id: recipeId, inventory_item_id: itemId, qty_per_unit: 1, group_type: "food" });
    expect(lineRes.status).toBe(201);

    const costRes = await request(app).get(`/api/recipes/${recipeId}/cost`).set(auth());
    expect(costRes.status).toBe(200);
    expect(costRes.body.cost.food_cost).toBeGreaterThan(0);
    expect(costRes.body.cost.computed_cost).toBeGreaterThan(0);
    expect(costRes.body.cost.fc_pct).toBeGreaterThan(0);

    const getRes = await request(app).get(`/api/recipes/${recipeId}`).set(auth());
    expect(getRes.status).toBe(200);
    expect(getRes.body.recipe.lines).toHaveLength(1);

    await cleanupRecipe(recipeId, itemId);
  });

  test("exports a recipe card to PDF with Arabic names", async () => {
    const suffix = Date.now();
    const itemRes = await request(app)
      .post("/api/inventory")
      .set(auth())
      .send({ name: "سكر " + suffix, unit: "kg", quantity: 5, unit_cost: 10, conversion_factor: 1, yield_pct: 100, branch_id: branchId });
    expect(itemRes.status).toBe(201);
    const itemId = itemRes.body.item.id;

    const recipeRes = await request(app)
      .post("/api/recipes")
      .set(auth())
      .send({ name: "شاي أحمد " + suffix, recipe_type: "sold", price: 40, waste_rate_pct: 5, extra_labor: 1 });
    expect(recipeRes.status).toBe(201);
    const recipeId = recipeRes.body.recipe.id;

    const lineRes = await request(app)
      .post("/api/inventory/usage")
      .set(auth())
      .send({ menu_item_id: recipeId, inventory_item_id: itemId, qty_per_unit: 1, group_type: "food" });
    expect(lineRes.status).toBe(201);

    const pdfRes = await request(app)
      .get(`/api/recipes/${recipeId}/pdf`)
      .set(auth())
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers["content-type"]).toMatch(/application\/pdf/);
    expect(pdfRes.headers["content-disposition"]).toContain(`recipe-${recipeId}.pdf`);
    const pdf = pdfRes.body.toString("latin1");
    expect(pdfRes.body.slice(0, 4).toString()).toBe("%PDF");
    // The embedded TrueType font replaces Helvetica, so Arabic has real glyphs.
    expect(pdf).toContain("/BaseFont");
    expect(pdf).toContain("Amiri");
    expect(pdf).not.toContain("/BaseFont /Helvetica");
    expect(pdf).toMatch(/\/FontFile2/);

    const bad = await request(app).get("/api/recipes/not-a-uuid/pdf").set(auth());
    expect(bad.status).toBe(400);

    await cleanupRecipe(recipeId, itemId);
  });

  test("returns facets with the recipe list", async () => {
    const suffix = Date.now();
    const recipeRes = await request(app)
      .post("/api/recipes")
      .set(auth())
      .send({ name: "FacetDish " + suffix, recipe_type: "sold", price: 20 });
    expect(recipeRes.status).toBe(201);
    const recipeId = recipeRes.body.recipe.id;

    const listRes = await request(app).get("/api/recipes").set(auth());
    expect(listRes.status).toBe(200);
    expect(listRes.body.facets).toBeTruthy();
    expect(typeof listRes.body.facets.type.sold).toBe("number");
    expect(typeof listRes.body.facets.status.active).toBe("number");

    await cleanupRecipe(recipeId, null);
  });

  test("filters and targets", async () => {
    const suffix = Date.now();
    const recipeRes = await request(app)
      .post("/api/recipes")
      .set(auth())
      .send({ name: "Prep " + suffix, recipe_type: "prep", price: 0 });
    expect(recipeRes.status).toBe(201);
    const recipeId = recipeRes.body.recipe.id;

    const listRes = await request(app).get("/api/recipes?type=prep").set(auth());
    expect(listRes.status).toBe(200);
    expect(listRes.body.recipes.some((r) => r.id === recipeId)).toBe(true);

    const bad = await request(app).get("/api/recipes?type=foo").set(auth());
    expect(bad.status).toBe(400);

    const tRes = await request(app)
      .patch("/api/recipes/targets")
      .set(auth())
      .send({ fc_pct: 25, tc_pct: 40 });
    expect(tRes.status).toBe(200);
    expect(tRes.body.targets.fc_pct).toBe(25);

    const tg = await request(app).get("/api/recipes/targets").set(auth());
    expect(tg.status).toBe(200);

    await cleanupRecipe(recipeId, null);
  });

  test("archive blocked when used as sub-recipe", async () => {
    const suffix = Date.now();
    const parent = await request(app).post("/api/recipes").set(auth()).send({ name: "Parent " + suffix, recipe_type: "sold", price: 10 });
    expect(parent.status).toBe(201);
    const parentId = parent.body.recipe.id;
    const child = await request(app).post("/api/recipes").set(auth()).send({ name: "Child " + suffix, recipe_type: "prep", price: 0 });
    expect(child.status).toBe(201);
    const childId = child.body.recipe.id;

    // link child as sub-recipe
    const link = await request(app).post("/api/inventory/usage").set(auth()).send({ menu_item_id: parentId, sub_menu_item_id: childId, qty_per_unit: 1, group_type: "food" });
    expect(link.status).toBe(201);

    const del = await request(app).delete(`/api/recipes/${childId}`).set(auth());
    expect(del.status).toBe(409);

    await cleanupRecipe(parentId, null);
    await pool.query("DELETE FROM menu_items WHERE id = $1", [childId]);
  });
});

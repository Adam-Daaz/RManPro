"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

const RESTAURANT_ID = "a0000000-0000-0000-0000-000000000001";

let token;
let branchId;
let categories = [];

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
  const cats = await request(app).get("/api/recipes/categories").set(auth());
  categories = cats.body.categories || [];
});

const auth = () => ({ Authorization: `Bearer ${token}` });

function catOf(kind) {
  return categories.find((c) => c.kind === kind) || categories[0];
}

async function createMaterial(over) {
  const suffix = Date.now() + Math.floor(Math.random() * 10000);
  const res = await request(app)
    .post("/api/inventory")
    .set(auth())
    .send({
      name: "Ing " + suffix,
      unit: "g",
      quantity: 0,
      unit_cost: 0.1,
      conversion_factor: 1,
      yield_pct: 80,
      branch_id: branchId,
      ...over,
    });
  expect(res.status).toBe(201);
  return res.body.item;
}

async function cleanupRecipe(id) {
  if (!id) return;
  await pool.query("DELETE FROM recipes WHERE id = $1", [id]);
}

async function cleanupMaterial(id) {
  if (!id) return;
  await pool.query("DELETE FROM inventory_transactions WHERE inventory_item_id = $1", [id]);
  await pool.query("DELETE FROM inventory_lots WHERE inventory_item_id = $1", [id]);
  await pool.query("DELETE FROM inventory_stock WHERE inventory_item_id = $1", [id]);
  await pool.query("DELETE FROM inventory_items WHERE id = $1", [id]);
}

describe("recipes page API", () => {
  test("creates a recipe with lines and returns the full cost breakdown", async () => {
    const suffix = Date.now();
    const mat = await createMaterial({});
    const pack = await createMaterial({ unit_cost: 5, yield_pct: 100, material_type: "packaging" });
    const res = await request(app)
      .post("/api/recipes")
      .set(auth())
      .send({
        name: "Dish API " + suffix,
        recipe_category_id: catOf("dish").id,
        price: 40,
        waste_rate_pct: 10,
        extra_labor: 5,
        portion_mode: "count",
        servings_per_batch: 4,
        lines: [
          { material_id: mat.id, qty: 200, group_type: "food" },
          { material_id: pack.id, qty: 1, group_type: "pack" },
        ],
      });
    expect(res.status).toBe(201);
    const recipe = res.body.recipe;
    expect(recipe.name).toBe("Dish API " + suffix);
    expect(recipe.kind).toBe("dish");
    expect(recipe.lines).toHaveLength(2);
    const foodLine = recipe.lines.find((l) => l.material_id === mat.id);
    expect(foodLine.ap_qty).toBeCloseTo(250, 4);
    expect(foodLine.ep_price).toBeCloseTo(0.125, 4);
    expect(foodLine.line_cost).toBeCloseTo(25, 4);
    expect(recipe.food_cost).toBeCloseTo(25, 4);
    expect(recipe.packaging_cost).toBeCloseTo(5, 4);
    expect(recipe.waste_cost).toBeCloseTo(2.5, 4);
    expect(recipe.batch_cost).toBeCloseTo(37.5, 4);
    expect(recipe.portions).toBeCloseTo(4, 4);
    expect(recipe.portion_cost).toBeCloseTo(9.375, 4);
    expect(recipe.fc_pct).toBeCloseTo(15.625, 4);
    expect(recipe.tc_pct).toBeCloseTo(23.4375, 4);
    expect(recipe.margin).toBeCloseTo(30.625, 4);
    expect(recipe.ideal_price).toBeCloseTo(20.8333, 4);
    expect(recipe.suggested_price).toBe(40);

    const get = await request(app).get(`/api/recipes/${recipe.id}`).set(auth());
    expect(get.status).toBe(200);
    expect(get.body.recipe.lines).toHaveLength(2);

    await cleanupRecipe(recipe.id);
    await cleanupMaterial(mat.id);
    await cleanupMaterial(pack.id);
  });

  test("raising a material price updates the recipe and its dependents", async () => {
    const suffix = Date.now();
    const mat = await createMaterial({ unit_cost: 2, yield_pct: 100 });
    const base = await request(app)
      .post("/api/recipes")
      .set(auth())
      .send({
        name: "Base API " + suffix,
        recipe_category_id: catOf("prep").id,
        portion_mode: "count",
        servings_per_batch: 1,
        lines: [{ material_id: mat.id, qty: 5 }],
      });
    expect(base.status).toBe(201);
    const parent = await request(app)
      .post("/api/recipes")
      .set(auth())
      .send({
        name: "Parent API " + suffix,
        recipe_category_id: catOf("dish").id,
        price: 50,
        lines: [{ sub_recipe_id: base.body.recipe.id, qty: 2 }],
      });
    expect(parent.status).toBe(201);
    expect(parent.body.recipe.food_cost).toBeCloseTo(20, 4);

    const upd = await request(app)
      .patch(`/api/inventory/${mat.id}`)
      .set(auth())
      .send({ unit_cost: 4 });
    expect(upd.status).toBe(200);

    const after = await request(app).get(`/api/recipes/${parent.body.recipe.id}`).set(auth());
    expect(after.status).toBe(200);
    expect(after.body.recipe.food_cost).toBeCloseTo(40, 4);
    expect(after.body.recipe.used_in).toBeDefined();

    const baseAfter = await request(app).get(`/api/recipes/${base.body.recipe.id}`).set(auth());
    expect(baseAfter.body.recipe.used_in.map((r) => r.id)).toContain(parent.body.recipe.id);

    await cleanupRecipe(parent.body.recipe.id);
    await cleanupRecipe(base.body.recipe.id);
    await cleanupMaterial(mat.id);
  });

  test("rejects self-reference and cycles without crashing the list", async () => {
    const suffix = Date.now();
    const a = await request(app)
      .post("/api/recipes")
      .set(auth())
      .send({ name: "CycleA " + suffix, recipe_category_id: catOf("prep").id, servings_per_batch: 1 });
    const b = await request(app)
      .post("/api/recipes")
      .set(auth())
      .send({ name: "CycleB " + suffix, recipe_category_id: catOf("prep").id, servings_per_batch: 1 });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    const aId = a.body.recipe.id;
    const bId = b.body.recipe.id;

    const self = await request(app)
      .patch(`/api/recipes/${aId}`)
      .set(auth())
      .send({ lines: [{ sub_recipe_id: aId, qty: 1 }] });
    expect(self.status).toBe(400);
    expect(self.body.error.message).toMatch(/itself/i);

    const link = await request(app)
      .patch(`/api/recipes/${aId}`)
      .set(auth())
      .send({ lines: [{ sub_recipe_id: bId, qty: 1 }] });
    expect(link.status).toBe(200);
    const cycle = await request(app)
      .patch(`/api/recipes/${bId}`)
      .set(auth())
      .send({ lines: [{ sub_recipe_id: aId, qty: 1 }] });
    expect(cycle.status).toBe(400);
    expect(cycle.body.error.message).toMatch(/cycle/i);

    const list = await request(app).get("/api/recipes?q=Cycle").set(auth());
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body.recipes)).toBe(true);

    await cleanupRecipe(aId);
    await cleanupRecipe(bId);
  });

  test("filters, status paused, sorting and facets work", async () => {
    const suffix = Date.now();
    const dish = await request(app)
      .post("/api/recipes")
      .set(auth())
      .send({ name: "FilterDish " + suffix, recipe_category_id: catOf("dish").id, price: 0 });
    const prep = await request(app)
      .post("/api/recipes")
      .set(auth())
      .send({ name: "FilterPrep " + suffix, recipe_category_id: catOf("prep").id, servings_per_batch: 1 });
    expect(dish.status).toBe(201);
    expect(prep.status).toBe(201);
    const dishId = dish.body.recipe.id;
    const prepId = prep.body.recipe.id;

    const paused = await request(app).patch(`/api/recipes/${prepId}`).set(auth()).send({ status: "paused" });
    expect(paused.status).toBe(200);
    expect(paused.body.recipe.status).toBe("paused");

    const activeList = await request(app).get(`/api/recipes?q=Filter&sort=name_asc`).set(auth());
    expect(activeList.body.recipes.map((r) => r.id)).toContain(dishId);
    expect(activeList.body.recipes.map((r) => r.id)).not.toContain(prepId);
    expect(activeList.body.facets.status.paused).toBeGreaterThanOrEqual(1);
    expect(activeList.body.recipes.find((r) => r.id === dishId).alerts.some((a) => a.code === "no_price")).toBe(true);

    const pausedList = await request(app).get(`/api/recipes?q=Filter&status=paused`).set(auth());
    expect(pausedList.body.recipes.map((r) => r.id)).toEqual([prepId]);

    const badSort = await request(app).get("/api/recipes?sort=nope").set(auth());
    expect(badSort.status).toBe(400);

    const badSelf = await request(app).get("/api/recipes/not-a-uuid").set(auth());
    expect(badSelf.status).toBe(400);

    await cleanupRecipe(dishId);
    await cleanupRecipe(prepId);
  });

  test("exports a recipe card to PDF with Arabic names", async () => {
    const suffix = Date.now();
    const item = await createMaterial({ name: "سكر " + suffix, unit: "kg", unit_cost: 10, yield_pct: 100 });
    const recipeRes = await request(app)
      .post("/api/recipes")
      .set(auth())
      .send({
        name: "شاي أحمد " + suffix,
        recipe_category_id: catOf("dish").id,
        price: 40,
        waste_rate_pct: 5,
        extra_labor: 1,
        lines: [{ material_id: item.id, qty: 1, group_type: "food" }],
      });
    expect(recipeRes.status).toBe(201);
    const recipeId = recipeRes.body.recipe.id;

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
    expect(pdf).toContain("/BaseFont");
    expect(pdf).toContain("Amiri");
    expect(pdf).not.toContain("/BaseFont /Helvetica");
    expect(pdf).toMatch(/\/FontFile2/);

    const bad = await request(app).get("/api/recipes/not-a-uuid/pdf").set(auth());
    expect(bad.status).toBe(400);

    await cleanupRecipe(recipeId);
    await cleanupMaterial(item.id);
  });

  test("imports recipes from CSV with preview and commit", async () => {
    const suffix = Date.now();
    const mat = await createMaterial({ name: "ImportMat " + suffix, unit_cost: 1, yield_pct: 100 });
    const catName = catOf("dish").name;
    const header = "recipe_name,category,portion_mode,servings_per_batch,output_qty,output_unit,portion_size,price,waste_rate_pct,mix_weight_pct,fc_target,tc_target,extra_labor,extra_packaging,extra_overhead,line_type,item_name,qty,group_type";
    const recipeName = "ImportDish " + suffix;
    const csv = [
      header,
      `${recipeName},${catName},count,2,,,,"20",0,,,,0,0,0,material,ImportMat ${suffix},5,food`,
    ].join("\n");
    const preview = await request(app).post("/api/recipes/import/preview").set(auth()).send({ csv });
    expect(preview.status).toBe(200);
    expect(preview.body.total).toBe(1);
    expect(preview.body.valid_count).toBe(1);
    const commit = await request(app).post("/api/recipes/import/commit").set(auth()).send({ csv });
    expect(commit.status).toBe(200);
    expect(commit.body.created).toBe(1);
    const row = await pool.query("SELECT id FROM recipes WHERE restaurant_id = $1 AND name = $2", [RESTAURANT_ID, recipeName]);
    expect(row.rows).toHaveLength(1);
    await cleanupRecipe(row.rows[0].id);
    await cleanupMaterial(mat.id);
  });
});

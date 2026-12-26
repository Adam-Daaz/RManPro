"use strict";

/**
 * Recipes operations API: POS link with inventory_usage sync, sales mix,
 * purchase plan, cost history, waste report, suggested price apply, and
 * recipe-based cost in menu engineering.
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

const RESTAURANT_ID = "a0000000-0000-0000-0000-000000000001";

let token;
let branchId;
let staffId;
let recipeCategoryId;
let menuCategoryId;

const auth = () => ({ Authorization: `Bearer ${token}` });

// Reports cut days in Riyadh time. Use the same day for the fixture and the
// query so the test passes at any UTC hour.
function today() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

beforeAll(async () => {
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  expect(login.status).toBe(200);
  token = login.body.access_token;
  const b = await pool.query("SELECT id FROM branches WHERE restaurant_id = $1 ORDER BY name LIMIT 1", [RESTAURANT_ID]);
  branchId = b.rows[0].id;
  const s = await pool.query("SELECT id FROM staff WHERE restaurant_id = $1 AND phone = $2", [RESTAURANT_ID, "0501111111"]);
  staffId = s.rows[0].id;
  const cats = await request(app).get("/api/recipes/categories").set(auth());
  const list = cats.body.categories || [];
  recipeCategoryId = (list.find((c) => c.kind === "dish") || list[0]).id;
  const mc = await pool.query("SELECT id FROM categories WHERE restaurant_id = $1 ORDER BY name LIMIT 1", [RESTAURANT_ID]);
  menuCategoryId = mc.rows[0].id;
});

afterAll(async () => {
  await pool.end();
});

async function createMaterial(over) {
  const suffix = Date.now() + Math.floor(Math.random() * 10000);
  const res = await request(app)
    .post("/api/inventory")
    .set(auth())
    .send({
      name: "Ops Ing " + suffix,
      unit: "g",
      quantity: 100,
      unit_cost: 0.1,
      conversion_factor: 1,
      yield_pct: 80,
      branch_id: branchId,
      ...over,
    });
  expect(res.status).toBe(201);
  return res.body.item;
}

describe("recipes operations", () => {
  let material;
  let menuItemId;
  let recipeId;
  let orderId;

  afterAll(async () => {
    if (orderId) {
      await pool.query("DELETE FROM order_items WHERE order_id = $1", [orderId]);
      await pool.query("DELETE FROM orders WHERE id = $1", [orderId]);
    }
    if (recipeId) await pool.query("DELETE FROM recipes WHERE id = $1", [recipeId]);
    if (menuItemId) await pool.query("DELETE FROM menu_items WHERE id = $1", [menuItemId]);
    if (material) {
      await pool.query("DELETE FROM inventory_transactions WHERE inventory_item_id = $1", [material.id]);
      await pool.query("DELETE FROM inventory_lots WHERE inventory_item_id = $1", [material.id]);
      await pool.query("DELETE FROM inventory_stock WHERE inventory_item_id = $1", [material.id]);
      await pool.query("DELETE FROM inventory_items WHERE id = $1", [material.id]);
    }
  });

  test("links a recipe to a POS menu item and syncs inventory_usage", async () => {
    material = await createMaterial({});
    const mi = await pool.query(
      `INSERT INTO menu_items (restaurant_id, category_id, name, price)
       VALUES ($1, $2, $3, 20) RETURNING id`,
      [RESTAURANT_ID, menuCategoryId, "Ops Dish " + Date.now()]
    );
    menuItemId = mi.rows[0].id;

    const res = await request(app)
      .post("/api/recipes")
      .set(auth())
      .send({
        name: "Ops Recipe " + Date.now(),
        recipe_category_id: recipeCategoryId,
        price: 12,
        waste_rate_pct: 10,
        portion_mode: "count",
        servings_per_batch: 4,
        menu_item_id: menuItemId,
        lines: [{ material_id: material.id, qty: 200, group_type: "food" }],
      });
    expect(res.status).toBe(201);
    recipeId = res.body.recipe.id;
    expect(res.body.recipe.menu_item_id).toBe(menuItemId);
    expect(res.body.recipe.menu_item_name).toBeTruthy();

    const usage = await pool.query(
      "SELECT inventory_item_id, qty_per_unit FROM inventory_usage WHERE restaurant_id = $1 AND menu_item_id = $2",
      [RESTAURANT_ID, menuItemId]
    );
    expect(usage.rows).toHaveLength(1);
    expect(usage.rows[0].inventory_item_id).toBe(material.id);
    expect(Number(usage.rows[0].qty_per_unit)).toBe(200);

    const miRow = await pool.query("SELECT cost FROM menu_items WHERE id = $1", [menuItemId]);
    expect(Number(miRow.rows[0].cost)).toBeCloseTo(res.body.recipe.portion_cost, 2);
  });

  test("reports sales mix, purchase plan, and waste against recipe costs", async () => {
    const order = await pool.query(
      `INSERT INTO orders (restaurant_id, status, payment_status, grand_total, created_at)
       VALUES ($1, 'paid', 'paid', 60, now()) RETURNING id`,
      [RESTAURANT_ID]
    );
    orderId = order.rows[0].id;
    await pool.query(
      `INSERT INTO order_items (restaurant_id, order_id, menu_item_id, name_snapshot, unit_price, qty, line_total, status)
       VALUES ($1, $2, $3, 'Ops Dish', 20, 3, 60, 'served')`,
      [RESTAURANT_ID, orderId, menuItemId]
    );
    const d = today();

    const mix = await request(app).get(`/api/recipes/sales-mix?from=${d}&to=${d}`).set(auth());
    expect(mix.status).toBe(200);
    const dish = mix.body.dishes.find((x) => x.id === recipeId);
    expect(dish).toBeTruthy();
    expect(dish.qty_sold).toBe(3);
    expect(dish.revenue).toBe(60);
    expect(dish.classification).toBeTruthy();

    const plan = await request(app).get(`/api/recipes/purchase-plan?from=${d}&to=${d}`).set(auth());
    expect(plan.status).toBe(200);
    const row = plan.body.items.find((x) => x.material_id === material.id);
    expect(row).toBeTruthy();
    expect(row.required_qty).toBeCloseTo(600, 1);
    expect(plan.body.totals.materials).toBeGreaterThanOrEqual(1);

    await pool.query(
      `INSERT INTO inventory_transactions (restaurant_id, inventory_item_id, type, qty_change, qty_after, staff_id, note)
       VALUES ($1, $2, 'waste', -5, 95, $3, 'ops test waste')`,
      [RESTAURANT_ID, material.id, staffId]
    );
    const waste = await request(app).get(`/api/recipes/waste-report?from=${d}&to=${d}`).set(auth());
    expect(waste.status).toBe(200);
    const byRecipe = waste.body.by_recipe.find((x) => x.id === recipeId);
    expect(byRecipe).toBeTruthy();
    expect(byRecipe.expected_waste).toBeCloseTo(1.88, 1);
    expect(waste.body.totals.actual_waste).toBeGreaterThanOrEqual(0.5);
    const byMat = waste.body.by_material.find((x) => x.material_id === material.id);
    expect(byMat).toBeTruthy();
    expect(byMat.actual_waste).toBeCloseTo(0.5, 2);
  });

  test("stores daily cost history and returns it", async () => {
    const list = await request(app).get("/api/recipes?status=all").set(auth());
    expect(list.status).toBe(200);
    const hist = await request(app).get(`/api/recipes/${recipeId}/history`).set(auth());
    expect(hist.status).toBe(200);
    expect(hist.body.history.length).toBeGreaterThanOrEqual(1);
    const last = hist.body.history[hist.body.history.length - 1];
    // The history row stores the database day, which can differ from the
    // Riyadh report day near midnight UTC.
    const day = await pool.query("SELECT CURRENT_DATE::text AS d");
    expect(last.date).toBe(day.rows[0].d);
    expect(last.portion_cost).toBeCloseTo(6.875, 2);
  });

  test("menu engineering uses the linked recipe cost", async () => {
    const res = await request(app).get(`/api/reports/menu-engineering?from=${today()}&to=${today()}`).set(auth());
    expect(res.status).toBe(200);
    const item = res.body.items.find((x) => x.id === menuItemId);
    expect(item).toBeTruthy();
    expect(item.cost_source).toBe("recipe");
    expect(item.food_cost_per_unit).toBeCloseTo(6.875, 2);
  });

  test("applies the suggested price to the recipe and menu item and logs the change", async () => {
    const res = await request(app).post(`/api/recipes/${recipeId}/apply-price`).set(auth()).send({});
    expect(res.status).toBe(200);
    expect(res.body.recipe.price).toBe(15);
    expect(Number(res.body.change.old_price)).toBe(12);
    expect(Number(res.body.change.new_price)).toBe(15);
    const mi = await pool.query("SELECT price FROM menu_items WHERE id = $1", [menuItemId]);
    expect(Number(mi.rows[0].price)).toBe(15);
    const log = await pool.query(
      "SELECT COUNT(*)::int AS c FROM recipe_price_changes WHERE recipe_id = $1",
      [recipeId]
    );
    expect(log.rows[0].c).toBe(1);
    const again = await request(app).post(`/api/recipes/${recipeId}/apply-price`).set(auth()).send({});
    expect(again.status).toBe(409);
  });

  test("unlinking removes inventory_usage rows for the menu item", async () => {
    const res = await request(app).patch(`/api/recipes/${recipeId}`).set(auth()).send({ menu_item_id: null });
    expect(res.status).toBe(200);
    expect(res.body.recipe.menu_item_id).toBeNull();
    const usage = await pool.query(
      "SELECT COUNT(*)::int AS c FROM inventory_usage WHERE restaurant_id = $1 AND menu_item_id = $2",
      [RESTAURANT_ID, menuItemId]
    );
    expect(usage.rows[0].c).toBe(0);
  });
});

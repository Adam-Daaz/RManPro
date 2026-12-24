"use strict";

/**
 * Atlas phase 4 — margin guardrails.
 *
 * The real margin comes from the recipe at the purchase price, not from what
 * the manager hopes. Under the target, one alert stands with a suggested price;
 * back above it, the alert resolves. One open alert per item, never two.
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let adminToken;
let managerToken;
let cashierToken;
let restaurantId;
let branchId;
let categoryId;
let itemId;
let materialId;
let recipeId;
let recipeCategoryId;

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function login(phone, password) {
  const res = await request(app).post("/api/auth/login").send({ phone, password });
  if (res.status !== 200) throw new Error(`login failed for ${phone}: ${res.status}`);
  return res.body.access_token;
}

beforeAll(async () => {
  await pool.query("SELECT 1");
  adminToken = await login("0501111111", "Admin@1234");
  managerToken = await login("0502222222", "Admin@1234");
  cashierToken = await login("0503333333", "123456");

  const staff = await pool.query("SELECT restaurant_id FROM staff WHERE phone = $1", [
    "0502222222",
  ]);
  restaurantId = staff.rows[0].restaurant_id;

  const branch = await request(app)
    .post("/api/branches")
    .set(auth(adminToken))
    .send({ name: `MGN ${String(Date.now()).slice(-6)}` });
  expect(branch.status).toBe(201);
  branchId = branch.body.branch.id;

  const suffix = String(Date.now()).slice(-6);
  const category = await request(app)
    .post("/api/menu/categories")
    .set(auth(managerToken))
    .send({ name: `هامش ${suffix}`, station: "kitchen" });
  expect(category.status).toBe(201);
  categoryId = category.body.category.id;

  const item = await request(app)
    .post("/api/menu/items")
    .set(auth(managerToken))
    .send({
      category_id: categoryId,
      name: `صنف هامش ${suffix}`,
      price: 20,
      target_margin_pct: 60,
    });
  expect(item.status).toBe(201);
  itemId = item.body.item.id;
  expect(Number(item.body.item.target_margin_pct)).toBe(60);

  const material = await pool.query(
    `INSERT INTO inventory_items (restaurant_id, name, unit, unit_cost, conversion_factor, yield_pct)
     VALUES ($1, $2, 'g', 5, 1, 100) RETURNING id`,
    [restaurantId, `مادة هامش ${suffix}`]
  );
  materialId = material.rows[0].id;

  await pool.query(
    `INSERT INTO inventory_lots (restaurant_id, inventory_item_id, branch_id, received_qty, remaining_qty, unit_cost)
     VALUES ($1, $2, $3, 100, 100, 5)`,
    [restaurantId, materialId, branchId]
  );

  const recipeCategory = await pool.query(
    `INSERT INTO recipe_categories (restaurant_id, name, kind, is_sellable)
     VALUES ($1, $2, 'dish', TRUE) RETURNING id`,
    [restaurantId, `تصنيف هامش ${suffix}`]
  );
  recipeCategoryId = recipeCategory.rows[0].id;

  const recipe = await pool.query(
    `INSERT INTO recipes (restaurant_id, recipe_category_id, name, price, servings_per_batch, portion_mode, menu_item_id)
     VALUES ($1, $2, $3, 20, 1, 'count', $4) RETURNING id`,
    [restaurantId, recipeCategoryId, `وصفة هامش ${suffix}`, itemId]
  );
  recipeId = recipe.rows[0].id;

  await pool.query(
    `INSERT INTO recipe_lines (restaurant_id, recipe_id, material_id, group_type, qty)
     VALUES ($1, $2, $3, 'food', 2)`,
    [restaurantId, recipeId, materialId]
  );
});

afterAll(async () => {
  await pool.query("DELETE FROM margin_alerts WHERE menu_item_id = $1", [itemId]);
  if (recipeId) await pool.query("DELETE FROM recipes WHERE id = $1", [recipeId]);
  if (itemId) await pool.query("UPDATE menu_items SET is_active = FALSE WHERE id = $1", [itemId]);
  if (categoryId) await pool.query("UPDATE categories SET is_active = FALSE WHERE id = $1", [categoryId]);
  if (recipeCategoryId)
    await pool.query("DELETE FROM recipe_categories WHERE id = $1", [recipeCategoryId]);
  await pool.query("DELETE FROM inventory_lots WHERE branch_id = $1", [branchId]);
  if (materialId) await pool.query("DELETE FROM inventory_items WHERE id = $1", [materialId]);
  if (branchId) await pool.query("DELETE FROM branches WHERE id = $1", [branchId]);
  await pool.end();
});

describe("margin alerts", () => {
  it("raises one alert under target with a suggested price", async () => {
    const run = await request(app)
      .post("/api/menu/margin-check")
      .set(auth(managerToken));
    expect(run.status).toBe(200);
    expect(run.body.checked).toBeGreaterThanOrEqual(1);

    const list = await request(app)
      .get("/api/menu/margin-alerts")
      .set(auth(managerToken));
    expect(list.status).toBe(200);
    const alert = list.body.alerts.find((a) => a.menu_item_id === itemId);
    expect(alert).toBeTruthy();
    // 2 g × 5.00 = 10.00 cost on a 20.00 price → 50% against a 60% target.
    expect(Number(alert.cost)).toBe(10);
    expect(Number(alert.margin_pct)).toBe(50);
    expect(Number(alert.target_pct)).toBe(60);
    // 10 / (1 - 0.60) = 25.00
    expect(Number(alert.suggested_price)).toBe(25);

    // A second run updates the same open row instead of adding another one.
    await request(app).post("/api/menu/margin-check").set(auth(managerToken));
    const open = await pool.query(
      "SELECT COUNT(*)::int AS c FROM margin_alerts WHERE menu_item_id = $1 AND status = 'open'",
      [itemId]
    );
    expect(open.rows[0].c).toBe(1);
  });

  it("resolves the alert when the target is met again", async () => {
    const updated = await request(app)
      .patch(`/api/menu/items/${itemId}`)
      .set(auth(managerToken))
      .send({ target_margin_pct: 40 });
    expect(updated.status).toBe(200);

    // The price update already runs the check in the background; a manual run
    // right after it must agree, not open a second alert.
    const run = await request(app).post("/api/menu/margin-check").set(auth(managerToken));
    expect(run.status).toBe(200);
    expect(run.body.opened).toBe(0);

    const list = await request(app)
      .get("/api/menu/margin-alerts")
      .set(auth(managerToken));
    expect(list.body.alerts.find((a) => a.menu_item_id === itemId)).toBeUndefined();

    const row = await pool.query(
      "SELECT status FROM margin_alerts WHERE menu_item_id = $1 ORDER BY created_at DESC LIMIT 1",
      [itemId]
    );
    expect(row.rows[0].status).toBe("resolved");
  });

  it("keeps the check and the alerts to management", async () => {
    const run = await request(app).post("/api/menu/margin-check").set(auth(cashierToken));
    expect(run.status).toBe(403);
    const list = await request(app).get("/api/menu/margin-alerts").set(auth(cashierToken));
    expect(list.status).toBe(403);
  });
});

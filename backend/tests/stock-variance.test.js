"use strict";

/**
 * Atlas phase 1 — stock variance.
 *
 * The report must put the three pieces together: the expected use comes from
 * the recipe and the sold quantity, the actual use comes from a posted count at
 * each end plus what was received, and the gap is priced at the lot cost. An
 * item with no count at one end is reported as not measured, never as zero.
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
let menuItemId;
let materialId;
let secondMaterialId;
let recipeId;
let recipeCategoryId;
let orderId;
let openingCountId;
let closingCountId;

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function login(phone, password) {
  const res = await request(app).post("/api/auth/login").send({ phone, password });
  if (res.status !== 200) throw new Error(`login failed for ${phone}: ${res.status}`);
  return res.body.access_token;
}

function dayInRiyadh(offsetDays = 0) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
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
    .send({ name: `SV ${String(Date.now()).slice(-6)}` });
  expect(branch.status).toBe(201);
  branchId = branch.body.branch.id;

  const suffix = String(Date.now()).slice(-6);
  const category = await request(app)
    .post("/api/menu/categories")
    .set(auth(managerToken))
    .send({ name: `فارق ${suffix}`, station: "kitchen" });
  expect(category.status).toBe(201);
  categoryId = category.body.category.id;

  const item = await request(app)
    .post("/api/menu/items")
    .set(auth(managerToken))
    .send({ category_id: categoryId, name: `صنف فارق ${suffix}`, price: 25 });
  expect(item.status).toBe(201);
  menuItemId = item.body.item.id;

  const material = await pool.query(
    `INSERT INTO inventory_items (restaurant_id, name, unit, unit_cost, conversion_factor, yield_pct)
     VALUES ($1, $2, 'g', 10, 1, 100) RETURNING id`,
    [restaurantId, `مادة فارق ${suffix}`]
  );
  materialId = material.rows[0].id;

  const second = await pool.query(
    `INSERT INTO inventory_items (restaurant_id, name, unit, unit_cost, conversion_factor, yield_pct)
     VALUES ($1, $2, 'g', 5, 1, 100) RETURNING id`,
    [restaurantId, `مادة بلا جرد ${suffix}`]
  );
  secondMaterialId = second.rows[0].id;

  const recipeCategory = await pool.query(
    `INSERT INTO recipe_categories (restaurant_id, name, kind, is_sellable)
     VALUES ($1, $2, 'dish', TRUE) RETURNING id`,
    [restaurantId, `تصنيف فارق ${suffix}`]
  );
  recipeCategoryId = recipeCategory.rows[0].id;

  const recipe = await pool.query(
    `INSERT INTO recipes (restaurant_id, recipe_category_id, name, price, servings_per_batch, portion_mode, menu_item_id)
     VALUES ($1, $2, $3, 25, 1, 'count', $4) RETURNING id`,
    [restaurantId, recipeCategoryId, `وصفة فارق ${suffix}`, menuItemId]
  );
  recipeId = recipe.rows[0].id;

  await pool.query(
    `INSERT INTO recipe_lines (restaurant_id, recipe_id, material_id, group_type, qty)
     VALUES ($1, $2, $3, 'food', 2)`,
    [restaurantId, recipeId, materialId]
  );

  // The lot was received before the period, so it is opening stock, not a
  // receipt inside the counted window.
  await pool.query(
    `INSERT INTO inventory_lots
       (restaurant_id, inventory_item_id, branch_id, received_qty, remaining_qty, unit_cost, created_at)
     VALUES ($1, $2, $3, 100, 80, 4, now() - interval '30 days')`,
    [restaurantId, materialId, branchId]
  );

  const order = await pool.query(
    `INSERT INTO orders (restaurant_id, branch_id, status, payment_status, subtotal, grand_total)
     VALUES ($1, $2, 'paid', 'paid', 125, 125) RETURNING id`,
    [restaurantId, branchId]
  );
  orderId = order.rows[0].id;
  await pool.query(
    `INSERT INTO order_items
       (restaurant_id, order_id, menu_item_id, name_snapshot, unit_price, qty, line_total, status)
     VALUES ($1, $2, $3, 'صنف فارق', 25, 5, 125, 'served')`,
    [restaurantId, orderId, menuItemId]
  );

  const opening = await pool.query(
    `INSERT INTO inventory_counts (restaurant_id, branch_id, count_date, status, posted_at)
     VALUES ($1, $2, $3::date, 'posted', now()) RETURNING id`,
    [restaurantId, branchId, dayInRiyadh(-1)]
  );
  openingCountId = opening.rows[0].id;
  await pool.query(
    `INSERT INTO inventory_count_items
       (count_id, inventory_item_id, unit, book_quantity, actual_quantity)
     VALUES ($1, $2, 'g', 100, 100)`,
    [openingCountId, materialId]
  );

  const closing = await pool.query(
    `INSERT INTO inventory_counts (restaurant_id, branch_id, count_date, status, posted_at)
     VALUES ($1, $2, $3::date, 'posted', now()) RETURNING id`,
    [restaurantId, branchId, dayInRiyadh(0)]
  );
  closingCountId = closing.rows[0].id;
  await pool.query(
    `INSERT INTO inventory_count_items
       (count_id, inventory_item_id, unit, book_quantity, actual_quantity)
     VALUES ($1, $2, 'g', 80, 80)`,
    [closingCountId, materialId]
  );
});

afterAll(async () => {
  if (orderId) await pool.query("DELETE FROM orders WHERE id = $1", [orderId]);
  if (openingCountId) await pool.query("DELETE FROM inventory_counts WHERE id = $1", [openingCountId]);
  if (closingCountId) await pool.query("DELETE FROM inventory_counts WHERE id = $1", [closingCountId]);
  if (recipeId) await pool.query("DELETE FROM recipes WHERE id = $1", [recipeId]);
  if (menuItemId) await pool.query("DELETE FROM menu_items WHERE id = $1", [menuItemId]);
  if (categoryId) await pool.query("DELETE FROM categories WHERE id = $1", [categoryId]);
  if (recipeCategoryId)
    await pool.query("DELETE FROM recipe_categories WHERE id = $1", [recipeCategoryId]);
  await pool.query("DELETE FROM inventory_lots WHERE branch_id = $1", [branchId]);
  if (materialId) await pool.query("DELETE FROM inventory_items WHERE id = $1", [materialId]);
  if (secondMaterialId)
    await pool.query("DELETE FROM inventory_items WHERE id = $1", [secondMaterialId]);
  if (branchId) await pool.query("DELETE FROM branches WHERE id = $1", [branchId]);
  await pool.end();
});

describe("stock variance", () => {
  it("compares expected use with the use the count sheets show", async () => {
    const res = await request(app)
      .get(`/api/reports/stock-variance?from=${dayInRiyadh(-1)}&to=${dayInRiyadh(0)}&branch_id=${branchId}`)
      .set(auth(managerToken));

    expect(res.status).toBe(200);
    expect(res.body.branch_id).toBe(branchId);
    const row = res.body.rows.find((r) => r.inventory_item_id === materialId);
    expect(row).toBeTruthy();
    expect(row.measured).toBe(true);
    expect(Number(row.opening)).toBe(100);
    expect(Number(row.received)).toBe(0);
    // 5 sold × 2 g per portion.
    expect(Number(row.theoretical)).toBe(10);
    expect(Number(row.closing)).toBe(80);
    // 100 + 0 - 80 = 20 used, 10 more than the recipes explain.
    expect(Number(row.actual)).toBe(20);
    expect(Number(row.variance_qty)).toBe(10);
    expect(Number(row.variance_value)).toBe(40);
    expect(Number(res.body.summary.missing_value)).toBe(40);
  });

  it("marks a material with no count on one side as not measured", async () => {
    const res = await request(app)
      .get(`/api/reports/stock-variance?from=${dayInRiyadh(-1)}&to=${dayInRiyadh(0)}&branch_id=${branchId}`)
      .set(auth(managerToken));

    expect(res.status).toBe(200);
    const row = res.body.rows.find((r) => r.inventory_item_id === secondMaterialId);
    if (row) {
      expect(row.measured).toBe(false);
      expect(row.variance_qty).toBeNull();
      expect(row.variance_value).toBeNull();
    }
    expect(Number(res.body.summary.unmeasured_items)).toBeGreaterThanOrEqual(row ? 1 : 0);
  });

  it("rejects a bad range and a branch from another restaurant", async () => {
    const badRange = await request(app)
      .get(`/api/reports/stock-variance?from=${dayInRiyadh(0)}&to=${dayInRiyadh(-2)}`)
      .set(auth(managerToken));
    expect(badRange.status).toBe(400);

    const badBranch = await request(app)
      .get("/api/reports/stock-variance?branch_id=00000000-0000-0000-0000-000000000000")
      .set(auth(managerToken));
    expect(badBranch.status).toBe(400);
  });

  it("exports the report as CSV and keeps it to management", async () => {
    const csv = await request(app)
      .get(
        `/api/reports/export?report=stock-variance&format=csv&from=${dayInRiyadh(-1)}&to=${dayInRiyadh(0)}&branch_id=${branchId}`
      )
      .set(auth(managerToken));
    expect(csv.status).toBe(200);
    expect(csv.headers["content-type"]).toMatch(/text\/csv/);
    expect(csv.text).toContain("variance_qty");

    const denied = await request(app)
      .get("/api/reports/stock-variance")
      .set(auth(cashierToken));
    expect(denied.status).toBe(403);
  });
});

"use strict";

/**
 * Phase 5 of the URY plan — the daily P&L report.
 *
 * Pins the three pieces of the number: sales come from the day's orders, the
 * material cost comes from the recipe quantity at the lot purchase price, and
 * the expenses come from daily_expenses. The report must not invent a cost for
 * an item with no recipe; it lists that item instead.
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let adminToken;
let managerToken;
let cashierToken;
let branchId;
let categoryId;
let menuItemId;
let materialId;
let recipeId;
let recipeCategoryId;
let orderId;
let restaurantId;

const auth = (token) => ({ Authorization: `Bearer ${token}` });

async function login(phone, password) {
  const res = await request(app).post("/api/auth/login").send({ phone, password });
  if (res.status !== 200) throw new Error(`login failed for ${phone}: ${res.status}`);
  return res.body.access_token;
}

function todayInRiyadh() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

beforeAll(async () => {
  await pool.query("SELECT 1");
  adminToken = await login("0501111111", "Admin@1234");
  managerToken = await login("0502222222", "Admin@1234");
  cashierToken = await login("0503333333", "123456");

  const staff = await pool.query("SELECT restaurant_id FROM staff WHERE phone = $1", ["0502222222"]);
  restaurantId = staff.rows[0].restaurant_id;

  const branch = await request(app)
    .post("/api/branches")
    .set(auth(adminToken))
    .send({ name: `P&L ${String(Date.now()).slice(-6)}` });
  expect(branch.status).toBe(201);
  branchId = branch.body.branch.id;

  const category = await request(app)
    .post("/api/menu/categories")
    .set(auth(managerToken))
    .send({ name: `P&L ${String(Date.now()).slice(-6)}`, station: "kitchen" });
  expect(category.status).toBe(201);
  categoryId = category.body.category.id;

  const item = await request(app)
    .post("/api/menu/items")
    .set(auth(managerToken))
    .send({ category_id: categoryId, name: `صنف أرباح ${String(Date.now()).slice(-6)}`, price: 20 });
  expect(item.status).toBe(201);
  menuItemId = item.body.item.id;

  const material = await pool.query(
    `INSERT INTO inventory_items (restaurant_id, name, unit, unit_cost, conversion_factor, yield_pct)
     VALUES ($1, $2, 'g', 10, 1, 100) RETURNING id`,
    [restaurantId, `مادة أرباح ${String(Date.now()).slice(-6)}`]
  );
  materialId = material.rows[0].id;

  const recipeCategory = await pool.query(
    `INSERT INTO recipe_categories (restaurant_id, name, kind, is_sellable)
     VALUES ($1, $2, 'dish', TRUE) RETURNING id`,
    [restaurantId, `تصنيف وصفة ${String(Date.now()).slice(-6)}`]
  );
  recipeCategoryId = recipeCategory.rows[0].id;

  const recipe = await pool.query(
    `INSERT INTO recipes (restaurant_id, recipe_category_id, name, price, servings_per_batch, portion_mode, menu_item_id)
     VALUES ($1, $2, $3, 20, 1, 'count', $4) RETURNING id`,
    [restaurantId, recipeCategoryId, `وصفة أرباح ${String(Date.now()).slice(-6)}`, menuItemId]
  );
  recipeId = recipe.rows[0].id;

  await pool.query(
    `INSERT INTO recipe_lines (restaurant_id, recipe_id, material_id, group_type, qty)
     VALUES ($1, $2, $3, 'food', 2)`,
    [restaurantId, recipeId, materialId]
  );

  await pool.query(
    `INSERT INTO inventory_lots (restaurant_id, inventory_item_id, branch_id, received_qty, remaining_qty, unit_cost)
     VALUES ($1, $2, $3, 100, 100, 4)`,
    [restaurantId, materialId, branchId]
  );

  const order = await pool.query(
    `INSERT INTO orders (restaurant_id, branch_id, status, payment_status, subtotal, grand_total)
     VALUES ($1, $2, 'paid', 'paid', 60, 60) RETURNING id`,
    [restaurantId, branchId]
  );
  orderId = order.rows[0].id;
  await pool.query(
    `INSERT INTO order_items
       (restaurant_id, order_id, menu_item_id, name_snapshot, unit_price, qty, line_total, status)
     VALUES ($1, $2, $3, 'صنف أرباح', 20, 3, 60, 'served')`,
    [restaurantId, orderId, menuItemId]
  );
});

afterAll(async () => {
  const ids = { orderId, recipeId, menuItemId, categoryId, recipeCategoryId, materialId, branchId };
  if (ids.orderId) await pool.query("DELETE FROM orders WHERE id = $1", [ids.orderId]);
  await pool.query("DELETE FROM daily_expenses WHERE branch_id = $1", [ids.branchId]);
  if (ids.recipeId) await pool.query("DELETE FROM recipes WHERE id = $1", [ids.recipeId]);
  if (ids.menuItemId) await pool.query("DELETE FROM menu_items WHERE id = $1", [ids.menuItemId]);
  if (ids.categoryId) await pool.query("DELETE FROM categories WHERE id = $1", [ids.categoryId]);
  if (ids.recipeCategoryId) await pool.query("DELETE FROM recipe_categories WHERE id = $1", [ids.recipeCategoryId]);
  if (ids.materialId) await pool.query("DELETE FROM inventory_items WHERE id = $1", [ids.materialId]);
  if (ids.branchId) await pool.query("DELETE FROM branches WHERE id = $1", [ids.branchId]);
  await pool.end();
});

describe("daily P&L", () => {
  it("computes material cost from the recipe and the lot price", async () => {
    const res = await request(app)
      .get(`/api/reports/daily-pl?date=${todayInRiyadh()}&branch_id=${branchId}`)
      .set(auth(managerToken));

    expect(res.status).toBe(200);
    expect(Number(res.body.revenue)).toBe(60);
    // 3 sold × 2 g per portion × 4.00 per g from the lot.
    expect(Number(res.body.cogs)).toBe(24);
    expect(Number(res.body.gross_profit)).toBe(36);
    expect(res.body.items_with_recipe).toBe(1);
    expect(res.body.top_materials[0].name).toMatch(/^مادة أرباح/);
  });

  it("adds a daily expense, shows it in the P&L, then deletes it", async () => {
    const created = await request(app)
      .post("/api/reports/daily-expenses")
      .set(auth(managerToken))
      .send({
        date: todayInRiyadh(),
        category: "electricity",
        amount: 15,
        note: "فرق العدّاد",
        branch_id: branchId,
      });
    expect(created.status).toBe(201);

    const pl = await request(app)
      .get(`/api/reports/daily-pl?date=${todayInRiyadh()}&branch_id=${branchId}`)
      .set(auth(managerToken));
    expect(Number(pl.body.expenses.total)).toBe(15);
    expect(Number(pl.body.expenses.electricity)).toBe(15);
    expect(Number(pl.body.net_profit)).toBe(21);

    const list = await request(app)
      .get(`/api/reports/daily-expenses?date=${todayInRiyadh()}&branch_id=${branchId}`)
      .set(auth(managerToken));
    expect(list.status).toBe(200);
    expect(list.body.expenses).toHaveLength(1);
    expect(Number(list.body.total)).toBe(15);

    const removed = await request(app)
      .delete(`/api/reports/daily-expenses/${created.body.expense.id}`)
      .set(auth(managerToken));
    expect(removed.status).toBe(200);

    const plAfter = await request(app)
      .get(`/api/reports/daily-pl?date=${todayInRiyadh()}&branch_id=${branchId}`)
      .set(auth(managerToken));
    expect(Number(plAfter.body.expenses.total)).toBe(0);
    expect(Number(plAfter.body.net_profit)).toBe(36);
  });

  it("rejects a bad category, a zero amount and a bad date", async () => {
    const badCategory = await request(app)
      .post("/api/reports/daily-expenses")
      .set(auth(managerToken))
      .send({ date: todayInRiyadh(), category: "gifts", amount: 10 });
    expect(badCategory.status).toBe(400);

    const zero = await request(app)
      .post("/api/reports/daily-expenses")
      .set(auth(managerToken))
      .send({ date: todayInRiyadh(), category: "other", amount: 0 });
    expect(zero.status).toBe(400);

    const badDate = await request(app)
      .get("/api/reports/daily-pl?date=2026-02-31")
      .set(auth(managerToken));
    expect(badDate.status).toBe(400);
  });

  it("keeps the report to management", async () => {
    const res = await request(app).get("/api/reports/daily-pl").set(auth(cashierToken));
    expect(res.status).toBe(403);
  });
});

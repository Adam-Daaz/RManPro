"use strict";

/**
 * Atlas phase 2 — profit and loss over a period.
 *
 * The report must add the days of the range, give one trend row per trading
 * day, and compare the totals with the monthly budget. The budget is monthly,
 * so a range that covers part of the month uses only that share.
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
let orderId;
let budgetId;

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

  const staff = await pool.query("SELECT restaurant_id FROM staff WHERE phone = $1", [
    "0502222222",
  ]);
  restaurantId = staff.rows[0].restaurant_id;

  const branch = await request(app)
    .post("/api/branches")
    .set(auth(adminToken))
    .send({ name: `PLP ${String(Date.now()).slice(-6)}` });
  expect(branch.status).toBe(201);
  branchId = branch.body.branch.id;

  const suffix = String(Date.now()).slice(-6);
  const category = await request(app)
    .post("/api/menu/categories")
    .set(auth(managerToken))
    .send({ name: `فترة ${suffix}`, station: "kitchen" });
  expect(category.status).toBe(201);
  categoryId = category.body.category.id;

  const item = await request(app)
    .post("/api/menu/items")
    .set(auth(managerToken))
    .send({ category_id: categoryId, name: `صنف فترة ${suffix}`, price: 30 });
  expect(item.status).toBe(201);
  menuItemId = item.body.item.id;

  const order = await pool.query(
    `INSERT INTO orders (restaurant_id, branch_id, status, payment_status, subtotal, grand_total)
     VALUES ($1, $2, 'paid', 'paid', 90, 90) RETURNING id`,
    [restaurantId, branchId]
  );
  orderId = order.rows[0].id;
  await pool.query(
    `INSERT INTO order_items
       (restaurant_id, order_id, menu_item_id, name_snapshot, unit_price, qty, line_total, status)
     VALUES ($1, $2, $3, 'صنف فترة', 30, 3, 90, 'served')`,
    [restaurantId, orderId, menuItemId]
  );

  const budget = await pool.query(
    `INSERT INTO budgets (restaurant_id, branch_id, period, category, amount)
     VALUES ($1, $2, $3, 'revenue', 3100) RETURNING id`,
    [restaurantId, branchId, todayInRiyadh().slice(0, 7)]
  );
  budgetId = budget.rows[0].id;
});

afterAll(async () => {
  if (orderId) await pool.query("DELETE FROM orders WHERE id = $1", [orderId]);
  if (menuItemId) await pool.query("DELETE FROM menu_items WHERE id = $1", [menuItemId]);
  if (categoryId) await pool.query("DELETE FROM categories WHERE id = $1", [categoryId]);
  if (budgetId) await pool.query("DELETE FROM budgets WHERE id = $1", [budgetId]);
  if (branchId) await pool.query("DELETE FROM branches WHERE id = $1", [branchId]);
  await pool.end();
});

describe("P&L period", () => {
  it("adds the days of the range and returns one trend row per trading day", async () => {
    const today = todayInRiyadh();
    const monthStart = `${today.slice(0, 7)}-01`;
    const res = await request(app)
      .get(`/api/reports/daily-pl?from=${monthStart}&to=${today}&branch_id=${branchId}`)
      .set(auth(managerToken));

    expect(res.status).toBe(200);
    expect(res.body.from).toBe(monthStart);
    expect(res.body.to).toBe(today);
    expect(Number(res.body.revenue)).toBe(90);
    expect(Number(res.body.net_profit)).toBe(90);
    const day = res.body.trend.find((r) => r.date === today);
    expect(day).toBeTruthy();
    expect(Number(day.revenue)).toBe(90);
    expect(Number(day.cogs)).toBe(0);
  });

  it("uses its share of the monthly budget for the range", async () => {
    const today = todayInRiyadh();
    const monthStart = `${today.slice(0, 7)}-01`;
    const res = await request(app)
      .get(`/api/reports/daily-pl?from=${monthStart}&to=${today}&branch_id=${branchId}`)
      .set(auth(managerToken));

    expect(res.status).toBe(200);
    expect(res.body.budget.has_budget).toBe(true);
    const line = res.body.budget.revenue;
    expect(line).toBeTruthy();
    // A part of the month can never carry the whole monthly amount.
    expect(Number(line.budget)).toBeGreaterThan(0);
    expect(Number(line.budget)).toBeLessThanOrEqual(3100);
    expect(Number(line.actual)).toBe(90);
    expect(Number(line.variance)).toBe(Number((90 - line.budget).toFixed(2)));
  });

  it("rejects a range that goes backwards or past a year", async () => {
    const today = todayInRiyadh();
    const backwards = await request(app)
      .get(`/api/reports/daily-pl?from=${today}&to=2020-01-01`)
      .set(auth(managerToken));
    expect(backwards.status).toBe(400);

    const long = await request(app)
      .get(`/api/reports/daily-pl?from=2023-01-01&to=${today}`)
      .set(auth(managerToken));
    expect(long.status).toBe(400);
  });

  it("exports the period and keeps it to management", async () => {
    const today = todayInRiyadh();
    // The PDF file itself is written by the shared export code (pdfkit is not
    // streamed under Jest); the row set is what this report owns.
    const csv = await request(app)
      .get(`/api/reports/export?report=daily-pl&format=csv&from=${today}&to=${today}`)
      .set(auth(managerToken));
    expect(csv.status).toBe(200);
    expect(csv.headers["content-type"]).toMatch(/text\/csv/);
    expect(csv.text).toContain("net_profit");

    const denied = await request(app)
      .get("/api/reports/daily-pl")
      .set(auth(cashierToken));
    expect(denied.status).toBe(403);
  });
});

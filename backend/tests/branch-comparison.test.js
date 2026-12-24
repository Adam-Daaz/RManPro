"use strict";

/**
 * Atlas phase 9 — all branches on one screen.
 *
 * The endpoint runs the same P&L for each branch of the restaurant, so the
 * revenue, material cost, expenses and net profit of two branches can be read
 * side by side, and the totals add up.
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let adminToken;
let managerToken;
let restaurantId;
const branchIds = [];
const orderIds = [];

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

async function branchWithOrder(name, total) {
  const branch = await request(app)
    .post("/api/branches")
    .set(auth(adminToken))
    .send({ name });
  expect(branch.status).toBe(201);
  branchIds.push(branch.body.branch.id);
  const order = await pool.query(
    `INSERT INTO orders (restaurant_id, branch_id, status, payment_status, subtotal, grand_total)
     VALUES ($1, $2, 'paid', 'paid', $3, $3) RETURNING id`,
    [restaurantId, branch.body.branch.id, total]
  );
  orderIds.push(order.rows[0].id);
  return branch.body.branch.id;
}

beforeAll(async () => {
  await pool.query("SELECT 1");
  adminToken = await login("0501111111", "Admin@1234");
  managerToken = await login("0502222222", "Admin@1234");
  const staff = await pool.query("SELECT restaurant_id FROM staff WHERE phone = $1", [
    "0502222222",
  ]);
  restaurantId = staff.rows[0].restaurant_id;
});

afterAll(async () => {
  if (orderIds.length) await pool.query("DELETE FROM orders WHERE id = ANY($1::uuid[])", [orderIds]);
  for (const id of branchIds) {
    await pool.query("DELETE FROM branches WHERE id = $1", [id]);
  }
  await pool.end();
});

describe("branch comparison", () => {
  it("puts two branches side by side and adds their totals", async () => {
    const suffix = String(Date.now()).slice(-6);
    const first = await branchWithOrder(`فرع أ ${suffix}`, 100);
    const second = await branchWithOrder(`فرع ب ${suffix}`, 250);
    const today = todayInRiyadh();

    const res = await request(app)
      .get(`/api/reports/branches?from=${today}&to=${today}`)
      .set(auth(managerToken));
    expect(res.status).toBe(200);

    const rows = res.body.branches;
    const a = rows.find((row) => row.branch_id === first);
    const b = rows.find((row) => row.branch_id === second);
    expect(Number(a.revenue)).toBe(100);
    expect(Number(b.revenue)).toBe(250);
    expect(a.orders_count).toBe(1);
    expect(Number(a.net_profit)).toBe(100);
    expect(res.body.totals.orders_count).toBeGreaterThanOrEqual(2);
    expect(Number(res.body.totals.revenue)).toBeGreaterThanOrEqual(350);
    expect(res.body.totals.net_margin_pct).not.toBeNull();
  });

  it("keeps the branch switch and refuses a foreign branch", async () => {
    const today = todayInRiyadh();
    const suffix = String(Date.now()).slice(-6);
    const only = await branchWithOrder(`فرع وحيد ${suffix}`, 80);

    const res = await request(app)
      .get(`/api/reports/branches?from=${today}&to=${today}&branch_id=${only}`)
      .set(auth(managerToken));
    expect(res.status).toBe(200);
    expect(res.body.branches).toHaveLength(1);
    expect(res.body.branches[0].branch_id).toBe(only);

    const bad = await request(app)
      .get(
        `/api/reports/branches?from=${today}&to=${today}&branch_id=00000000-0000-0000-0000-000000000000`
      )
      .set(auth(managerToken));
    expect(bad.status).toBe(400);
  });

  it("keeps the branch report to management", async () => {
    const cashier = await login("0503333333", "123456");
    const res = await request(app)
      .get("/api/reports/branches")
      .set(auth(cashier));
    expect(res.status).toBe(403);
  });
});

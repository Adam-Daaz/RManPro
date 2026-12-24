"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let token;
let cashierToken;
let branchA;
let branchB;
let staffId;
let menuItemId;
const restaurantId = "a0000000-0000-0000-0000-000000000001";

const auth = (t = token) => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app).post("/api/auth/login").send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;
  const cashier = await request(app).post("/api/auth/login").send({ phone: "0503333333", password: "123456" });
  cashierToken = cashier.body.access_token;

  const me = await pool.query("SELECT id FROM staff WHERE phone = '0501111111'");
  staffId = me.rows[0].id;

  const mi = await pool.query("SELECT id FROM menu_items WHERE restaurant_id = $1 LIMIT 1", [restaurantId]);
  menuItemId = mi.rows[0].id;

  const stamp = Date.now();
  const a = await request(app).post("/api/branches").set(auth()).send({ name: `KP A ${stamp}` });
  const b = await request(app).post("/api/branches").set(auth()).send({ name: `KP B ${stamp}` });
  expect(a.status).toBe(201);
  expect(b.status).toBe(201);
  branchA = a.body.branch.id;
  branchB = b.body.branch.id;

  await seedOrder({ branch: branchA, hour: 10, confirmedAfter: 2, readyAfter: 12 });
  await seedOrder({ branch: branchA, hour: 11, confirmedAfter: 2, readyAfter: 22 });
  await seedOrder({ branch: branchB, hour: 12, confirmedAfter: 2, readyAfter: 5 });
});

afterAll(async () => {
  await pool.query("DELETE FROM branches WHERE id = ANY($1::uuid[])", [[branchA, branchB]]);
  await pool.end();
});

async function seedOrder({ branch, hour, confirmedAfter, readyAfter }) {
  const base = `(date_trunc('day', now() AT TIME ZONE 'Asia/Riyadh') + interval '${hour} hours') AT TIME ZONE 'Asia/Riyadh'`;
  const res = await pool.query(
    `INSERT INTO orders (restaurant_id, order_number, status, subtotal, grand_total, created_by, branch_id, created_at)
     VALUES ($1, $2::bigint, $3, 100, 100, $4, $5, ${base})
     RETURNING id`,
    [restaurantId, Date.now() * 1000 + hour, "served", staffId, branch]
  );
  const id = res.rows[0].id;
  await pool.query(
    `INSERT INTO order_items (restaurant_id, order_id, menu_item_id, name_snapshot, unit_price, qty, line_total)
     VALUES ($1, $2, $3, 'Test Item', 10, 1, 10)`,
    [restaurantId, id, menuItemId]
  );
  const log = (from, to, offsetMin) =>
    pool.query(
      `INSERT INTO order_status_log (restaurant_id, order_id, from_status, to_status, changed_by, role_at_time, source, created_at)
       VALUES ($1, $2, $3, $4, $5, 'admin', 'pos', ${base} + interval '${offsetMin} minutes')`,
      [restaurantId, id, from, to, staffId]
    );
  await log("pending", "confirmed", confirmedAfter);
  await log("confirmed", "ready", readyAfter);
  return id;
}

describe("kitchen performance report", () => {
  it("returns items and stations for the branch", async () => {
    const res = await request(app)
      .get(`/api/reports/kitchen-performance?period=today&branch_id=${branchA}`)
      .set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.items)).toBe(true);
    expect(Array.isArray(res.body.stations)).toBe(true);
    expect(res.body.items.length).toBeGreaterThan(0);
    expect(res.body.items[0]).toHaveProperty("avg_seconds");
    expect(res.body.items[0]).toHaveProperty("compliance_pct");
    const stationNames = res.body.stations.map((s) => s.station);
    expect(stationNames).toContain("kitchen");
  });

  it("keeps the other branch out", async () => {
    const res = await request(app)
      .get(`/api/reports/kitchen-performance?period=today&branch_id=${branchB}`)
      .set(auth());
    expect(res.status).toBe(200);
    expect(res.body.items.reduce((s, i) => s + i.orders_count, 0)).toBe(1);
  });

  it("rejects invalid prep target", async () => {
    const res = await request(app).get("/api/reports/kitchen-performance?period=today&prep_target_min=abc").set(auth());
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });

  it("exports CSV", async () => {
    const res = await request(app)
      .get(`/api/reports/export?report=kitchen-performance&period=today&branch_id=${branchA}`)
      .set(auth());
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/csv/);
    expect(res.text).toContain("item,station,orders,avg_prep_seconds");
  });

  it("is closed to cashiers", async () => {
    const res = await request(app).get("/api/reports/kitchen-performance").set(auth(cashierToken));
    expect(res.status).toBe(403);
  });

  it("returns empty items for a station that has no orders", async () => {
    const res = await request(app)
      .get(`/api/reports/kitchen-performance?period=today&branch_id=${branchA}&station=nonexistent-station`)
      .set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.items)).toBe(true);
    expect(res.body.items).toHaveLength(0);
    expect(Array.isArray(res.body.stations)).toBe(true);
  });

  it("returns empty items for a branch with no orders", async () => {
    const stamp = Date.now();
    const b = await request(app).post("/api/branches").set(auth()).send({ name: `Empty KP ${stamp}` });
    expect(b.status).toBe(201);
    const emptyBranch = b.body.branch.id;
    const res = await request(app)
      .get(`/api/reports/kitchen-performance?period=today&branch_id=${emptyBranch}`)
      .set(auth());
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(0);
    // cleanup
    await pool.query("DELETE FROM branches WHERE id = $1", [emptyBranch]);
  });
});
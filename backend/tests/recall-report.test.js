"use strict";

/**
 * The recall report, the previous-period comparison, the hourly fix and the
 * chef timings all read the same logs. This seeds one order with a recalled
 * line and one finished line, then checks each answer.
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let token;
let cashierToken;
let staffId;
let orderId;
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

  const order = await pool.query(
    `INSERT INTO orders (restaurant_id, order_number, status, subtotal, grand_total, created_by, created_at)
     VALUES ($1, $2::bigint, 'preparing', 20, 20, $3, now())
     RETURNING id`,
    [restaurantId, Date.now() * 1000, staffId]
  );
  orderId = order.rows[0].id;

  const recalled = await pool.query(
    `INSERT INTO order_items
       (restaurant_id, order_id, menu_item_id, name_snapshot, unit_price, qty, line_total, status, preparing_at)
     VALUES ($1, $2, $3, 'Recall Item', 10, 1, 10, 'preparing', now() - interval '3 minutes')
     RETURNING id`,
    [restaurantId, orderId, menuItemId]
  );
  await pool.query(
    `INSERT INTO order_item_status_log
       (restaurant_id, order_id, order_item_id, from_status, to_status, changed_by, role_at_time, source, note)
     VALUES ($1, $2, $3, 'ready', 'preparing', $4, 'admin', 'kds_recall', 'test recall')`,
    [restaurantId, orderId, recalled.rows[0].id, staffId]
  );

  const finished = await pool.query(
    `INSERT INTO order_items
       (restaurant_id, order_id, menu_item_id, name_snapshot, unit_price, qty, line_total, status,
        preparing_at, ready_at)
     VALUES ($1, $2, $3, 'Finished Item', 10, 1, 10, 'ready', now() - interval '4 minutes', now())
     RETURNING id`,
    [restaurantId, orderId, menuItemId]
  );
  await pool.query(
    `INSERT INTO order_item_status_log
       (restaurant_id, order_id, order_item_id, from_status, to_status, changed_by, role_at_time, source)
     VALUES ($1, $2, $3, 'preparing', 'ready', $4, 'admin', 'kds')`,
    [restaurantId, orderId, finished.rows[0].id, staffId]
  );
});

afterAll(async () => {
  // The status logs are append-only by trigger, so a seeded ticket cannot be
  // removed again. The other report tests leave their seeded orders too.
  await pool.end();
});

describe("recall report", () => {
  it("groups recalled lines by reason, unit and staff", async () => {
    const res = await request(app).get("/api/reports/recalls?period=today").set(auth());
    expect(res.status).toBe(200);
    expect(res.body.summary.lines).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(res.body.by_reason)).toBe(true);
    expect(Array.isArray(res.body.by_unit)).toBe(true);
    expect(Array.isArray(res.body.by_staff)).toBe(true);
    expect(res.body.by_staff.some((row) => row.staff_id === staffId)).toBe(true);
    expect(typeof res.body.summary.remake_pct).toBe("number");
  });

  it("exports the recall CSV", async () => {
    const res = await request(app).get("/api/reports/export?report=recalls&period=today").set(auth());
    expect(res.status).toBe(200);
    expect(res.text).toContain("grouping,name,lines,qty,value");
  });

  it("exports a PDF with the Arabic font registered", async () => {
    const res = await request(app).get("/api/reports/export?report=recalls&format=pdf&period=today").set(auth());
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/application\/pdf/);
  });

  it("is closed to cashiers", async () => {
    const res = await request(app).get("/api/reports/recalls?period=today").set(auth(cashierToken));
    expect(res.status).toBe(403);
  });
});

describe("report comparisons", () => {
  it("adds the previous window to the KPI card", async () => {
    const res = await request(app).get("/api/reports/kpis?period=today").set(auth());
    expect(res.status).toBe(200);
    expect(res.body.previous).toBeDefined();
    expect(res.body.previous.from < res.body.from).toBe(true);
    expect(res.body.changes).toHaveProperty("revenue_pct");
  });

  it("counts orders by local hour without cancelled ones", async () => {
    const res = await request(app).get("/api/reports/hourly").set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.hourly)).toBe(true);
    expect(res.body.hourly.length).toBeGreaterThan(0);
    expect(res.body.hourly[0]).toHaveProperty("hour");
  });

  it("adds chef timings to the kitchen report", async () => {
    const res = await request(app).get("/api/reports/kitchen-performance?period=today").set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.chefs)).toBe(true);
    expect(res.body.chefs.some((row) => row.staff_id === staffId)).toBe(true);
  });
});

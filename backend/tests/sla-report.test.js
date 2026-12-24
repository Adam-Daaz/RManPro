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

  const stamp = Date.now();
  const a = await request(app).post("/api/branches").set(auth()).send({ name: `SLA A ${stamp}` });
  const b = await request(app).post("/api/branches").set(auth()).send({ name: `SLA B ${stamp}` });
  expect(a.status).toBe(201);
  expect(b.status).toBe(201);
  branchA = a.body.branch.id;
  branchB = b.body.branch.id;

  // Order A: confirmed after 2 min, ready after 12 min (prep 10 min), served after 16 min (serve 4 min).
  await seedOrder({ branch: branchA, hour: 10, confirmedAfter: 2, readyAfter: 12, servedAfter: 16 });
  // Order B: ready after 22 min (prep 20 min -> over the 15 min target), served after 24 min.
  await seedOrder({ branch: branchA, hour: 11, confirmedAfter: 2, readyAfter: 22, servedAfter: 24 });
  // Order C is in another branch and must not be counted for branch A.
  await seedOrder({ branch: branchB, hour: 12, confirmedAfter: 2, readyAfter: 5, servedAfter: 6 });
  // Order D is still open: counted in orders_total, not in any timing.
  await seedOrder({ branch: branchA, hour: 13, confirmedAfter: 1, readyAfter: null, servedAfter: null });
});

afterAll(async () => {
  await pool.query("DELETE FROM branches WHERE id = ANY($1::uuid[])", [[branchA, branchB]]);
  await pool.end();
});

// Build the timestamps in Riyadh local time on today's business day, so the
// report's period=today window always matches the seeded orders.
async function seedOrder({ branch, hour, confirmedAfter, readyAfter, servedAfter }) {
  const base = `(date_trunc('day', now() AT TIME ZONE 'Asia/Riyadh') + interval '${hour} hours') AT TIME ZONE 'Asia/Riyadh'`;
  const res = await pool.query(
    `INSERT INTO orders (restaurant_id, order_number, status, subtotal, grand_total, created_by, branch_id, created_at)
     VALUES ($1, $2::bigint, $3, 100, 100, $4, $5, ${base})
     RETURNING id`,
    [restaurantId, Date.now() * 1000 + hour, servedAfter ? "served" : "confirmed", staffId, branch]
  );
  const id = res.rows[0].id;
  const log = (from, to, offsetMin) =>
    pool.query(
      `INSERT INTO order_status_log (restaurant_id, order_id, from_status, to_status, changed_by, role_at_time, source, created_at)
       VALUES ($1, $2, $3, $4, $5, 'admin', 'pos', ${base} + interval '${offsetMin} minutes')`,
      [restaurantId, id, from, to, staffId]
    );
  await log("pending", "confirmed", confirmedAfter);
  if (readyAfter !== null) {
    await log("confirmed", "ready", readyAfter);
    await log("ready", "served", servedAfter);
  }
  return id;
}

describe("SLA service-time report", () => {
  it("computes preparation, serving and total timings for the branch", async () => {
    const res = await request(app)
      .get(`/api/reports/sla?period=today&branch_id=${branchA}`)
      .set(auth());
    expect(res.status).toBe(200);
    const s = res.body.summary;
    expect(s.orders_total).toBe(3);
    expect(s.completed).toBe(2);

    // Prep: 600s and 1200s -> average 900s, median 900s, p90 1200s.
    expect(s.prep.count).toBe(2);
    expect(s.prep.avg_seconds).toBe(900);
    expect(s.prep.median_seconds).toBe(900);
    expect(s.prep.p90_seconds).toBe(1200);
    expect(s.prep.within_target).toBe(1);
    expect(s.prep.compliance_pct).toBe(50);

    // Serve: 240s and 120s -> average 180s, target 5 min -> all within.
    expect(s.serve.count).toBe(2);
    expect(s.serve.avg_seconds).toBe(180);
    expect(s.serve.compliance_pct).toBe(100);

    // Total: 960s and 1440s -> average 1200s, target 20 min -> one within.
    expect(s.total.avg_seconds).toBe(1200);
    expect(s.total.compliance_pct).toBe(50);
    expect(s.targets).toEqual({ prep_min: 15, serve_min: 5 });

    // Confirm timing covers the three confirmed orders (A, B, D); D is still
    // open, so it has no prep time but is not counted as an instant confirm.
    expect(s.confirm.count).toBe(3);

    expect(Array.isArray(res.body.days)).toBe(true);
    expect(res.body.days.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.day))).toBe(true);
    expect(res.body.days.reduce((sum, d) => sum + d.orders_count, 0)).toBe(3);
  });

  it("keeps the other branch out of its own report", async () => {
    const res = await request(app)
      .get(`/api/reports/sla?period=today&branch_id=${branchB}`)
      .set(auth());
    expect(res.status).toBe(200);
    expect(res.body.summary.orders_total).toBe(1);
    expect(res.body.summary.prep.avg_seconds).toBe(180);
  });

  it("accepts custom targets and rejects invalid ones", async () => {
    const custom = await request(app)
      .get(`/api/reports/sla?period=today&branch_id=${branchA}&prep_target_min=25`)
      .set(auth());
    expect(custom.status).toBe(200);
    expect(custom.body.summary.targets.prep_min).toBe(25);
    expect(custom.body.summary.prep.compliance_pct).toBe(100);

    const bad = await request(app)
      .get("/api/reports/sla?period=today&prep_target_min=abc")
      .set(auth());
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("validation_error");
  });

  it("exports the SLA rows as CSV", async () => {
    const res = await request(app)
      .get(`/api/reports/export?report=sla&period=today&branch_id=${branchA}`)
      .set(auth());
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/csv/);
    expect(res.text).toContain("id,order_type,day,confirm_seconds,prep_seconds,total_seconds");
    expect(res.text.split("\n").filter(Boolean)).toHaveLength(3);
  });

  it("is closed to cashiers", async () => {
    const res = await request(app).get("/api/reports/sla").set(auth(cashierToken));
    expect(res.status).toBe(403);
  });
});

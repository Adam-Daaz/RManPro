"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let token;
let cashierToken;
let branchA;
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
  // (branch assignment done after branch creation)

  const stamp = Date.now();
  const a = await request(app).post("/api/branches").set(auth()).send({ name: `Ledger A ${stamp}` });
  expect(a.status).toBe(201);
  branchA = a.body.branch.id;
  await pool.query("UPDATE staff SET branch_id = $1 WHERE id = $2", [branchA, staffId]);

  // Seed a shift with opening cash.
  const shiftRes = await pool.query(
    `INSERT INTO shifts (restaurant_id, staff_id, opening_cash, status, counted_cash, opened_at)
     VALUES ($1, $2, 100, 'closed', 100, now()) RETURNING id`,
    [restaurantId, staffId]
  );
  const shiftId = shiftRes.rows[0].id;

  // Order.
  const orderRes = await pool.query(
    `INSERT INTO orders (restaurant_id, order_number, status, payment_status, subtotal, grand_total, created_by, branch_id)
     VALUES ($1, $2::bigint, 'paid', 'paid', 50, 50, $3, $4) RETURNING id`,
    [restaurantId, Date.now() * 1000 + 1, staffId, branchA]
  );
  const orderId = orderRes.rows[0].id;

  // Payment (money in).
  await pool.query(
    `INSERT INTO payments (restaurant_id, order_id, shift_id, method, amount, idempotency_key, received_by)
     VALUES ($1, $2, $3, 'cash', 50, $4, $5)`,
    [restaurantId, orderId, shiftId, `idem-${Date.now()}`, staffId]
  );

  // Approved refund (money out).
  await pool.query(
    `INSERT INTO refunds (restaurant_id, order_id, amount, refund_method, reason_code, notes, requested_by, approved_by, shift_id, status, approved_at)
     VALUES ($1, $2, 10, 'cash', 'other', 'test refund', $3, $3, $4, 'approved', now())`,
    [restaurantId, orderId, staffId, shiftId]
  );

  // Cash movement out.
  await pool.query(
    `INSERT INTO cash_movements (restaurant_id, shift_id, kind, amount, reason_code, notes, created_by)
     VALUES ($1, $2, 'paid_out', 5, 'supplies', 'test payout', $3)`,
    [restaurantId, shiftId, staffId]
  );
});

afterAll(async () => {
  await pool.query("UPDATE staff SET branch_id = NULL WHERE id = $1", [staffId]);
  await pool.query("DELETE FROM branches WHERE id = $1", [branchA]);
  await pool.end();
});

describe("accounting ledger", () => {
  it("returns signed entries with running balance", async () => {
    const res = await request(app).get(`/api/reports/ledger?branch_id=${branchA}`).set(auth());
    expect(res.status).toBe(200);
    const types = res.body.entries.map((e) => e.entry_type);
    expect(types).toContain("payment");
    expect(types).toContain("refund");
    expect(types).toContain("cash_movement");
    expect(types).toContain("opening_cash");
    const payment = res.body.entries.find((e) => e.entry_type === "payment");
    expect(payment.amount).toBe(50);
    const refund = res.body.entries.find((e) => e.entry_type === "refund");
    expect(refund.amount).toBe(-10);
    const cm = res.body.entries.find((e) => e.entry_type === "cash_movement");
    expect(cm.amount).toBe(-5);
    const oc = res.body.entries.find((e) => e.entry_type === "opening_cash");
    expect(oc.amount).toBe(100);
    // running balance present and final balance matches sum.
    expect(res.body.entries.every((e) => typeof e.balance === "number")).toBe(true);
    const sum = res.body.entries.reduce((a, e) => a + Number(e.amount), 0);
    expect(res.body.balance).toBe(Math.round(sum * 100) / 100);
  });

  it("exports CSV with ledger columns", async () => {
    const res = await request(app)
      .get(`/api/reports/export?report=ledger&branch_id=${branchA}`)
      .set(auth());
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/csv/);
    expect(res.text).toContain("created_at,entry_type,reference,method,amount,staff_name,shift_id");
  });

  it("is closed to cashiers", async () => {
    const res = await request(app).get("/api/reports/ledger").set(auth(cashierToken));
    expect(res.status).toBe(403);
  });

  it("reports correct metadata on an empty page", async () => {
    const res = await request(app)
      .get(`/api/reports/ledger?branch_id=${branchA}&limit=1&offset=99999`)
      .set(auth());
    expect(res.status).toBe(200);
    expect(res.body.entries).toHaveLength(0);
    expect(res.body.total_count).toBeGreaterThan(0);
    expect(res.body.has_more).toBe(false);
    expect(res.body.opening_balance).toBe(res.body.balance);
  });

  it("keeps a continuous running balance across pages", async () => {
    const first = await request(app)
      .get(`/api/reports/ledger?branch_id=${branchA}&limit=2&offset=0`)
      .set(auth());
    const second = await request(app)
      .get(`/api/reports/ledger?branch_id=${branchA}&limit=2&offset=2`)
      .set(auth());
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    if (second.body.entries.length > 0) {
      expect(second.body.opening_balance).toBe(first.body.balance);
    }
    expect(first.body.has_more).toBe(first.body.total_count > first.body.entries.length);
  });
});
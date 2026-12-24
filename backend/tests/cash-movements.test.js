"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

const RESTAURANT = "a0000000-0000-0000-0000-000000000001";

let adminToken;
let managerToken;
let cashierToken;
let otherCashierToken;
let shiftId;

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
  otherCashierToken = await login("0503333333", "123456");

  // A dedicated cashier: other test files may keep shifts open for the seeded staff.
  const admin = await pool.query("SELECT password_hash FROM staff WHERE phone = '0501111111'");
  const phone = "05" + String(Date.now()).slice(-8);
  const created = await pool.query(
    `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, monthly_salary, hired_at, is_active)
     VALUES ($1, 'كاشير حركات النقد', $2, 'cashier', $3, 3000, now(), TRUE)
     RETURNING id`,
    [RESTAURANT, phone, admin.rows[0].password_hash]
  );
  expect(created.rows).toHaveLength(1);
  cashierToken = await login(phone, "Admin@1234");

  const opened = await request(app)
    .post("/api/shifts/open")
    .set(auth(cashierToken))
    .send({ opening_cash: 1000 });
  expect(opened.status).toBe(201);
  shiftId = opened.body.shift.id;
});

afterAll(async () => {
  await pool.end();
});

const move = (body, token = cashierToken) =>
  request(app).post(`/api/shifts/${shiftId}/cash-movements`).set(auth(token)).send(body);

describe("cash movements", () => {
  it("starts with the opening cash as the expected drawer", async () => {
    const res = await request(app).get("/api/shifts/current").set(auth(cashierToken));
    expect(res.status).toBe(200);
    expect(res.body.drawer.expected_cash).toBe(1000);
    expect(res.body.cash_movements).toEqual([]);
  });

  it("takes a cashier paid-out out of the expected drawer", async () => {
    const res = await move({ kind: "paid_out", amount: 50, reason_code: "supplies" });
    expect(res.status).toBe(201);
    expect(Number(res.body.movement.amount)).toBe(50);
    expect(res.body.drawer.expected_cash).toBe(950);
  });

  it("refuses a cashier payout above CASH_PAYOUT_CASHIER_LIMIT", async () => {
    const res = await move({ kind: "paid_out", amount: 500, reason_code: "maintenance" });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("payout_requires_approval");
  });

  it("lets a manager approve a payout above the cashier cap", async () => {
    const res = await move(
      { kind: "paid_out", amount: 500, reason_code: "maintenance" },
      managerToken
    );
    expect(res.status).toBe(201);
    expect(res.body.movement.approved_by).not.toBeNull();
    expect(res.body.drawer.expected_cash).toBe(450);
  });

  it("refuses to take out more than the drawer holds", async () => {
    // Manager, so the cashier cap cannot fire first and hide the drawer check.
    const res = await move(
      { kind: "paid_out", amount: 600, reason_code: "transport" },
      managerToken
    );
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("insufficient_drawer");
    expect(res.body.error.available_drawer).toBe(450);
  });

  it("records a cash drop without touching the drawer beyond its amount", async () => {
    const res = await move({ kind: "cash_drop", amount: 200, reason_code: "safe_deposit" });
    expect(res.status).toBe(201);
    expect(res.body.drawer.cash_drops).toBe(200);
    expect(res.body.drawer.expected_cash).toBe(250);
  });

  it("rejects a reason code that does not belong to the movement kind", async () => {
    const wrongKind = await move({ kind: "cash_drop", amount: 10, reason_code: "supplies" });
    expect(wrongKind.status).toBe(400);

    const bareOther = await move({ kind: "paid_out", amount: 10, reason_code: "other" });
    expect(bareOther.status).toBe(400);
  });

  it("keeps one cashier out of another cashier's drawer", async () => {
    const res = await move(
      { kind: "cash_drop", amount: 10, reason_code: "mid_shift" },
      otherCashierToken
    );
    expect(res.status).toBe(403);
  });

  it("closes the shift with the movements in expected_cash and the Z report", async () => {
    const closed = await request(app)
      .post(`/api/shifts/${shiftId}/close`)
      .set(auth(cashierToken))
      .send({ counted_cash: 250 });
    expect(closed.status).toBe(200);
    expect(Number(closed.body.shift.expected_cash)).toBe(250);
    expect(Number(closed.body.shift.difference)).toBe(0);

    const job = await pool.query(
      `SELECT payload FROM print_jobs
        WHERE restaurant_id = $1 AND type = 'shift_report' AND payload->>'shift_id' = $2`,
      [RESTAURANT, shiftId]
    );
    expect(job.rows).toHaveLength(1);
    const payload = job.rows[0].payload;
    expect(Number(payload.paid_out)).toBe(550);
    expect(Number(payload.cash_drops)).toBe(200);
    expect(Number(payload.expected_cash)).toBe(250);
    expect(Number(payload.counted_cash)).toBe(250);
  });

  it("refuses a movement on a closed shift", async () => {
    const res = await move({ kind: "cash_drop", amount: 10, reason_code: "mid_shift" });
    expect(res.status).toBe(409);
  });

  it("lists the three movements with their reasons", async () => {
    const res = await request(app)
      .get(`/api/shifts/${shiftId}/cash-movements`)
      .set(auth(adminToken));
    expect(res.status).toBe(200);
    expect(res.body.movements).toHaveLength(3);
    expect(res.body.movements.map((m) => m.reason_code)).toEqual([
      "supplies",
      "maintenance",
      "safe_deposit",
    ]);
    expect(res.body.drawer.expected_cash).toBe(250);
  });
});

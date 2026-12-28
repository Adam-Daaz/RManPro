"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool;

const RESTAURANT = "a0000000-0000-0000-0000-000000000001";

let adminToken;
let managerToken;
let cashierToken;
let otherCashierToken;
let shiftId;
let originalSettings;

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

  const saved = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [RESTAURANT]);
  originalSettings = saved.rows[0] ? saved.rows[0].settings : null;

  const admin = await pool.query("SELECT password_hash FROM staff WHERE phone = '0501111111'");
  const phone = "05" + String(Date.now()).slice(-8);
  const created = await pool.query(
    `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, monthly_salary, hired_at, is_active)
     VALUES ($1, 'كاشير ملخص الوردية', $2, 'cashier', $3, 3000, now(), TRUE)
     RETURNING id`,
    [RESTAURANT, phone, admin.rows[0].password_hash]
  );
  expect(created.rows).toHaveLength(1);
  cashierToken = await login(phone, "Admin@1234");

  const opened = await request(app)
    .post("/api/shifts/open")
    .set(auth(cashierToken))
    .send({ opening_cash: 500 });
  expect(opened.status).toBe(201);
  shiftId = opened.body.shift.id;

  const moved = await request(app)
    .post(`/api/shifts/${shiftId}/cash-movements`)
    .set(auth(cashierToken))
    .send({ kind: "paid_out", amount: 20, reason_code: "supplies" });
  expect(moved.status).toBe(201);
});

afterAll(async () => {
  await pool.query("UPDATE restaurants SET settings = $1::jsonb WHERE id = $2", [
    JSON.stringify(originalSettings || {}),
    RESTAURANT,
  ]);
  await pool
    .query("UPDATE shifts SET status = 'closed', closed_at = now() WHERE id = $1 AND status = 'open'", [shiftId])
    .catch(() => {});
  await pool.end();
});

describe("shift summary and blind count", () => {
  it("returns the same drawer figures as the close, with payment totals", async () => {
    const res = await request(app)
      .get(`/api/shifts/${shiftId}/summary`)
      .set(auth(adminToken));
    expect(res.status).toBe(200);
    expect(res.body.blind).toBe(false);
    expect(res.body.drawer.opening_cash).toBe(500);
    expect(res.body.drawer.cash_sales).toBe(0);
    expect(res.body.drawer.expected_cash).toBe(480);
    expect(Array.isArray(res.body.by_method)).toBe(true);
    expect(res.body.refunds_total).toBe(0);
    expect(res.body.shift.staff_name).toBeTruthy();
  });

  it("saves the blind count setting and keeps it off by default", async () => {
    const get = await request(app).get("/api/settings/shifts").set(auth(adminToken));
    expect(get.status).toBe(200);
    expect(get.body.blind_count).toBe(false);

    const bad = await request(app)
      .patch("/api/settings/shifts")
      .set(auth(adminToken))
      .send({ blind_count: "yes" });
    expect(bad.status).toBe(400);

    const patch = await request(app)
      .patch("/api/settings/shifts")
      .set(auth(adminToken))
      .send({ blind_count: true });
    expect(patch.status).toBe(200);
    expect(patch.body.blind_count).toBe(true);
  });

  it("hides the expected cash from the cashier on a blind count", async () => {
    const current = await request(app).get("/api/shifts/current").set(auth(cashierToken));
    expect(current.status).toBe(200);
    expect(current.body.drawer.expected_cash).toBeUndefined();
    expect(current.body.drawer.cash_sales).toBeUndefined();
    expect(current.body.drawer.cash_refunds).toBeUndefined();
    expect(current.body.drawer.cash_drops).toBeUndefined();
    expect(current.body.shift.expected_cash).toBeNull();

    const summary = await request(app)
      .get(`/api/shifts/${shiftId}/summary`)
      .set(auth(cashierToken));
    expect(summary.status).toBe(200);
    expect(summary.body.blind).toBe(true);
    expect(summary.body.drawer.expected_cash).toBeUndefined();
    expect(summary.body.drawer.cash_sales).toBeUndefined();
    expect(summary.body.drawer.cash_refunds).toBeUndefined();
    expect(summary.body.drawer.cash_drops).toBeUndefined();
    expect(summary.body.by_method.some((row) => row.method === "cash")).toBe(false);
    expect(summary.body.shift.expected_cash).toBeNull();
    // The cashier still sees the drawer lines they entered themselves.
    expect(summary.body.drawer.opening_cash).toBe(500);
    expect(summary.body.drawer.paid_out).toBe(20);

    const movements = await request(app)
      .get(`/api/shifts/${shiftId}/cash-movements`)
      .set(auth(cashierToken));
    expect(movements.status).toBe(200);
    expect(movements.body.drawer.expected_cash).toBeUndefined();
    expect(movements.body.drawer.cash_sales).toBeUndefined();

    // The manager still sees every drawer component.
    const full = await request(app)
      .get(`/api/shifts/${shiftId}/summary`)
      .set(auth(managerToken));
    expect(full.body.drawer.cash_sales).toBe(0);
    expect(full.body.drawer.cash_refunds).toBe(0);
    expect(full.body.drawer.cash_drops).toBe(0);
  });

  it("still shows the expected cash to the manager and admin", async () => {
    for (const token of [adminToken, managerToken]) {
      const res = await request(app).get(`/api/shifts/${shiftId}/summary`).set(auth(token));
      expect(res.status).toBe(200);
      expect(res.body.blind).toBe(false);
      expect(res.body.drawer.expected_cash).toBe(480);
    }
  });

  it("refuses another cashier's shift summary", async () => {
    const res = await request(app)
      .get(`/api/shifts/${shiftId}/summary`)
      .set(auth(otherCashierToken));
    expect(res.status).toBe(403);
  });

  it("closes without a note from a blind cashier and hides the difference everywhere", async () => {
    // The cashier cannot see the difference, so a missing note must not stop
    // the close. The manager still sees the difference on the summary.
    const closed = await request(app)
      .post(`/api/shifts/${shiftId}/close`)
      .set(auth(cashierToken))
      .send({ counted_cash: 470 });
    expect(closed.status).toBe(200);
    expect(closed.body.shift.status).toBe("closed");
    expect(closed.body.shift.expected_cash).toBeNull();
    expect(closed.body.shift.difference).toBeNull();

    const summary = await request(app)
      .get(`/api/shifts/${shiftId}/summary`)
      .set(auth(managerToken));
    expect(summary.status).toBe(200);
    expect(summary.body.blind).toBe(false);
    expect(Number(summary.body.shift.expected_cash)).toBe(480);
    expect(Number(summary.body.shift.difference)).toBe(-10);

    // The closed shift summary stays blind for its cashier.
    const ownSummary = await request(app)
      .get(`/api/shifts/${shiftId}/summary`)
      .set(auth(cashierToken));
    expect(ownSummary.status).toBe(200);
    expect(ownSummary.body.blind).toBe(true);
    expect(ownSummary.body.shift.difference).toBeNull();
    expect(ownSummary.body.shift.expected_cash).toBeNull();

    // The history list must not hand the difference back either.
    const list = await request(app).get("/api/shifts").set(auth(cashierToken));
    expect(list.status).toBe(200);
    const row = list.body.shifts.find((item) => item.id === shiftId);
    expect(row).toBeTruthy();
    expect(row.difference).toBeNull();
    expect(row.difference_note).toBeNull();
    expect(row.needs_review).toBe(false);

    // The manager list keeps the real difference.
    const adminList = await request(app).get("/api/shifts").set(auth(adminToken));
    const adminRow = adminList.body.shifts.find((item) => item.id === shiftId);
    expect(Number(adminRow.difference)).toBe(-10);
    expect(adminRow.needs_review).toBe(true);

    // The cashier print job carries no expected cash, difference or components.
    const job = await pool.query(
      "SELECT payload FROM print_jobs WHERE restaurant_id = $1 AND type = 'shift_report' AND payload->>'shift_id' = $2",
      [RESTAURANT, shiftId]
    );
    expect(job.rows.length).toBeGreaterThan(0);
    const payload = job.rows[job.rows.length - 1].payload;
    expect(payload.blind).toBe(true);
    expect(payload.expected_cash).toBeUndefined();
    expect(payload.difference).toBeUndefined();
    expect(payload.counted_cash).toBeUndefined();
    expect(payload.cash_sales).toBeUndefined();
    expect(Number(payload.opening_cash)).toBe(500);
    expect(Number(payload.paid_out)).toBe(20);
  });

  it("denies the difference report to a cashier and keeps it for a manager", async () => {
    const forbidden = await request(app)
      .get("/api/shifts/report/differences?period=today")
      .set(auth(cashierToken));
    expect(forbidden.status).toBe(403);
    const allowed = await request(app)
      .get("/api/shifts/report/differences?period=today")
      .set(auth(managerToken));
    expect(allowed.status).toBe(200);
    expect(Array.isArray(allowed.body.report)).toBe(true);
  });

  it("does not reveal the expected cash when a blind cashier overdraws the drawer", async () => {
    const opened = await request(app)
      .post("/api/shifts/open")
      .set(auth(cashierToken))
      .send({ opening_cash: 100 });
    expect(opened.status).toBe(201);
    const secondId = opened.body.shift.id;
    try {
      // 120 <= cashier payout limit (200) so the drawer check runs first.
      const refused = await request(app)
        .post(`/api/shifts/${secondId}/cash-movements`)
        .set(auth(cashierToken))
        .send({ kind: "paid_out", amount: 120, reason_code: "supplies" });
      expect(refused.status).toBe(400);
      expect(refused.body.error.code).toBe("insufficient_drawer");
      expect(refused.body.error.available_drawer).toBeUndefined();
      expect(refused.body.error.message).not.toContain("100");

      const current = await request(app).get("/api/shifts/current").set(auth(cashierToken));
      expect(current.status).toBe(200);
      expect(current.body.drawer.expected_cash).toBeUndefined();
    } finally {
      await request(app)
        .post(`/api/shifts/${secondId}/close`)
        .set(auth(cashierToken))
        .send({ counted_cash: 100 });
    }
  });
});

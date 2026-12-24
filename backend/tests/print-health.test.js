"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

const RESTAURANT = "a0000000-0000-0000-0000-000000000001";
let token;

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;
});

afterAll(async () => {
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

describe("print health", () => {
  it("reports failed jobs and asks for attention", async () => {
    await pool.query(
      `INSERT INTO print_jobs (restaurant_id, type, station, payload, status, attempts, last_error)
       VALUES ($1, 'receipt', 'cashier', '{}'::jsonb, 'failed', 5, 'printer_not_configured:cashier')`,
      [RESTAURANT]
    );

    const res = await request(app).get("/api/print/health").set(auth());
    expect(res.status).toBe(200);
    expect(res.body.failed).toBeGreaterThanOrEqual(1);
    expect(res.body.needs_attention).toBe(true);
    expect(typeof res.body.oldest_queued_age_s).toBe("number");
  });

  it("separates jobs waiting for an automatic retry from real failures", async () => {
    const job = await pool.query(
      `INSERT INTO print_jobs
         (restaurant_id, type, station, payload, status, attempts, last_error, next_attempt_at)
       VALUES ($1, 'receipt', 'cashier', '{}'::jsonb, 'failed', 1, 'printer offline',
               now() + interval '1 minute')
       RETURNING id`,
      [RESTAURANT]
    );
    try {
      const res = await request(app).get("/api/print/health").set(auth());
      expect(res.status).toBe(200);
      expect(res.body.waiting_retry).toBeGreaterThanOrEqual(1);
    } finally {
      await pool.query("DELETE FROM print_jobs WHERE id = $1", [job.rows[0].id]);
    }
  });

  it("closing a shift enqueues its Z report", async () => {
    // Own staff member so other test files' open shifts cannot interfere.
    const phone = "05" + String(Date.now()).slice(-8);
    // Seed PIN hash ("123456"); staff_credentials_present requires one hash.
    const PIN_HASH = "$2b$10$1MS3Y94NgoD7Lrb6ZpxateAF17WMSG9qAJQhvAK0lWrVyQdPbr7sO";
    const staff = await pool.query(
      `INSERT INTO staff (restaurant_id, name, phone, role, pin_hash, monthly_salary, hired_at, is_active)
       VALUES ($1, 'موظف تقرير الوردية', $2, 'cashier', $3, 3000, now(), TRUE)
       RETURNING id`,
      [RESTAURANT, phone, PIN_HASH]
    );

    const shift = await pool.query(
      `INSERT INTO shifts (restaurant_id, staff_id, opened_at, opening_cash, status)
       VALUES ($1, $2, now(), 100, 'open')
       RETURNING id`,
      [RESTAURANT, staff.rows[0].id]
    );
    const shiftId = shift.rows[0].id;

    const closed = await request(app)
      .post(`/api/shifts/${shiftId}/close`)
      .set(auth())
      .send({ counted_cash: 130, difference_note: "ok" });
    expect(closed.status).toBe(200);
    expect(closed.body.shift.status).toBe("closed");

    const jobs = await pool.query(
      `SELECT id, type, station, payload, status
         FROM print_jobs
        WHERE restaurant_id = $1 AND type = 'shift_report' AND payload->>'shift_id' = $2`,
      [RESTAURANT, shiftId]
    );
    expect(jobs.rows).toHaveLength(1);
    expect(jobs.rows[0].station).toBe("cashier");
    expect(jobs.rows[0].status).toBe("queued");
    expect(Number(jobs.rows[0].payload.counted_cash)).toBe(130);
  });
});

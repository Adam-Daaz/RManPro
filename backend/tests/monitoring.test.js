"use strict";

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app
const errorTracker = require("../src/lib/error-tracker");
const errorLog = require("../src/lib/error-log");

const RESTAURANT = "a0000000-0000-0000-0000-000000000001";
let token;

beforeAll(async () => {
  await pool.query("SELECT 1");
  const login = await request(app)
    .post("/api/auth/login")
    .send({ phone: "0501111111", password: "Admin@1234" });
  if (login.status !== 200) throw new Error("login failed");
  token = login.body.access_token;
  errorTracker.clear();
  // Old rows from earlier runs would make the counts move between runs.
  await pool.query("DELETE FROM error_log");
});

afterAll(async () => {
  await pool.end();
});

const auth = () => ({ Authorization: `Bearer ${token}` });

describe("monitoring overview", () => {
  it("requires authentication", async () => {
    const res = await request(app).get("/api/monitoring/overview");
    expect(res.status).toBe(401);
  });

  it("returns the aggregated shape", async () => {
    const res = await request(app).get("/api/monitoring/overview").set(auth());
    expect(res.status).toBe(200);
    expect(typeof res.body.needs_attention).toBe("boolean");
    expect(Array.isArray(res.body.alerts)).toBe(true);
    expect(res.body.print).toBeDefined();
    expect(typeof res.body.print.failed).toBe("number");
    expect(Array.isArray(res.body.shift_variances)).toBe(true);
    expect(res.body.lockouts).toBeDefined();
    expect(typeof res.body.lockouts.currently_locked).toBe("number");
    expect(res.body.errors).toBeDefined();
    expect(res.body.invoices).toBeDefined();
    expect(typeof res.body.invoices.rejected).toBe("number");
    expect(res.body.mail).toBeDefined();
    expect(typeof res.body.mail.configured).toBe("boolean");
  });

  it("flags a daily summary that is past its hour and not sent", async () => {
    const saved = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [RESTAURANT]);
    const original = saved.rows[0].settings || {};
    const next = JSON.parse(JSON.stringify(original));
    next.alerts = { ...(next.alerts || {}), email: "owner@example.com", daily_summary: true, summary_hour: 0 };
    next.smtp = { ...(next.smtp || {}), host: "smtp.example.com" };
    await pool.query("UPDATE restaurants SET settings = $1::jsonb WHERE id = $2", [
      JSON.stringify(next),
      RESTAURANT,
    ]);
    await pool.query(
      "DELETE FROM ops_mail_log WHERE restaurant_id = $1 AND kind = 'daily_summary'",
      [RESTAURANT]
    );

    try {
      const res = await request(app).get("/api/monitoring/overview").set(auth());
      expect(res.status).toBe(200);
      expect(res.body.mail.summary_pending).toBe(true);
      expect(res.body.alerts.some((a) => a.kind === "daily_summary_pending")).toBe(true);
    } finally {
      await pool.query("UPDATE restaurants SET settings = $1::jsonb WHERE id = $2", [
        JSON.stringify(original),
        RESTAURANT,
      ]);
    }
  });

  it("flags a failed print job", async () => {
    await pool.query(
      `INSERT INTO print_jobs (restaurant_id, type, station, payload, status, attempts, last_error)
       VALUES ($1, 'receipt', 'cashier', '{}'::jsonb, 'failed', 5, 'printer_not_configured:cashier')`,
      [RESTAURANT]
    );

    const res = await request(app).get("/api/monitoring/overview").set(auth());
    expect(res.status).toBe(200);
    expect(res.body.print.failed).toBeGreaterThanOrEqual(1);
    expect(res.body.needs_attention).toBe(true);
    expect(res.body.alerts.some((a) => a.kind === "print_jobs_failed")).toBe(true);
  });

  it("lists a closed shift whose difference exceeds tolerance", async () => {
    const phone = "05" + String(Date.now()).slice(-8);
    const PIN_HASH = "$2b$10$1MS3Y94NgoD7Lrb6ZpxateAF17WMSG9qAJQhvAK0lWrVyQdPbr7sO";
    const staff = await pool.query(
      `INSERT INTO staff (restaurant_id, name, phone, role, pin_hash, monthly_salary, hired_at, is_active)
       VALUES ($1, 'موظف مراقبة', $2, 'cashier', $3, 3000, now(), TRUE)
       RETURNING id`,
      [RESTAURANT, phone, PIN_HASH]
    );
    const shift = await pool.query(
      `INSERT INTO shifts (restaurant_id, staff_id, opened_at, opening_cash, expected_cash, counted_cash, status, closed_at)
       VALUES ($1, $2, now() - interval '1 hour', 100, 100, 150, 'closed', now())
       RETURNING id`,
      [RESTAURANT, staff.rows[0].id]
    );

    const res = await request(app).get("/api/monitoring/overview").set(auth());
    expect(res.status).toBe(200);
    expect(res.body.shift_variances.some((s) => s.shift_id === shift.rows[0].id)).toBe(true);

    await pool.query("DELETE FROM shifts WHERE id = $1", [shift.rows[0].id]);
    await pool.query("DELETE FROM staff WHERE id = $1", [staff.rows[0].id]);
  });

  it("records a failed overview once, through the shared error helper", async () => {
    const { overview } = require("../src/controllers/monitoring");
    errorTracker.clear();
    const res = {
      statusCode: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json() {
        return this;
      },
    };

    // A malformed restaurant id makes the first query throw before any handler
    // runs; only handleError may record it.
    await overview({ restaurant_id: "not-a-uuid", log: { error() {} } }, res);

    expect(res.statusCode).toBe(500);
    expect(errorTracker.count()).toBe(1);
  });

  it("tracks a recorded error", async () => {
    // Errors are scoped to their restaurant, so record one for the tenant whose
    // admin is about to read the overview.
    const staff = await pool.query(
      "SELECT restaurant_id FROM staff WHERE phone = '0501111111' LIMIT 1"
    );
    errorTracker.record(new Error("boom"), {
      method: "GET",
      originalUrl: "/x",
      restaurant_id: staff.rows[0].restaurant_id,
    });
    const res = await request(app).get("/api/monitoring/overview").set(auth());
    expect(res.status).toBe(200);
    expect(res.body.errors.total).toBeGreaterThanOrEqual(1);
    expect(res.body.alerts.some((a) => a.kind === "recent_errors")).toBe(true);
  });

  it("keeps errors after a restart and marks them handled", async () => {
    await pool.query("DELETE FROM error_log");
    const staff = await pool.query(
      "SELECT restaurant_id FROM staff WHERE phone = '0501111111' LIMIT 1"
    );
    errorTracker.record(new Error("disk full"), {
      method: "POST",
      originalUrl: "/api/orders",
      restaurant_id: staff.rows[0].restaurant_id,
    });
    // The write is async; the overview waits for it.
    await errorTracker.flush();

    const listed = await request(app).get("/api/monitoring/errors").set(auth());
    expect(listed.status).toBe(200);
    expect(listed.body.errors).toHaveLength(1);
    expect(listed.body.errors[0].message).toBe("disk full");
    expect(listed.body.errors[0].path).toBe("/api/orders");

    const resolved = await request(app)
      .post("/api/monitoring/errors/resolve")
      .set(auth())
      .send({});
    expect(resolved.status).toBe(200);
    expect(resolved.body.resolved).toBe(1);

    const after = await request(app).get("/api/monitoring/errors").set(auth());
    expect(after.body.errors).toHaveLength(0);

    // The handled list still shows the error, its time and who closed it.
    const handled = await request(app)
      .get("/api/monitoring/errors?resolved=1")
      .set(auth());
    expect(handled.status).toBe(200);
    expect(handled.body.errors).toHaveLength(1);
    expect(handled.body.errors[0].resolved_at).toBeTruthy();
    expect(typeof handled.body.errors[0].resolved_by_name).toBe("string");
    expect(handled.body.errors[0].resolved_by_name.length).toBeGreaterThan(0);
  });

  it("drops old handled errors and keeps the newest rows per restaurant", async () => {
    await pool.query("DELETE FROM error_log");
    const staff = await pool.query(
      "SELECT restaurant_id FROM staff WHERE phone = '0501111111' LIMIT 1"
    );
    const rid = staff.rows[0].restaurant_id;

    await pool.query(
      `INSERT INTO error_log (restaurant_id, at, message, resolved_at) VALUES
         ($1, now() - interval '30 days', 'old handled', now() - interval '30 days'),
         ($1, now() - interval '1 day', 'fresh handled', now()),
         ($1, now(), 'still open', NULL)`,
      [rid]
    );
    const first = await errorLog.prune({ days: 14, maxPerRestaurant: 100 });
    expect(first.deleted_resolved).toBe(1);

    // Six open rows with a cap of two leaves the two newest.
    for (let i = 0; i < 6; i += 1) {
      await pool.query(
        "INSERT INTO error_log (restaurant_id, at, message) VALUES ($1, now() + ($2 || ' seconds')::interval, $3)",
        [rid, i, `row ${i}`]
      );
    }
    const second = await errorLog.prune({ days: 14, maxPerRestaurant: 2 });
    expect(second.trimmed).toBeGreaterThanOrEqual(1);

    const left = await pool.query(
      "SELECT COUNT(*)::int AS c FROM error_log WHERE restaurant_id = $1",
      [rid]
    );
    expect(left.rows[0].c).toBe(2);
    const newest = await pool.query(
      "SELECT message FROM error_log WHERE restaurant_id = $1 ORDER BY at DESC LIMIT 1",
      [rid]
    );
    expect(newest.rows[0].message).toBe("row 5");
  });
});
"use strict";

/**
 * Atlas phase 3 — labour cost.
 *
 * The worked hours come from the shift window, and the hourly pay comes either
 * from staff.hourly_rate or from the monthly salary over the paid hours per
 * month. The P&L shows the cost, its share of sales and who made it.
 */

const request = require("supertest");
const app = require("../src/app");
const { adminPool } = require("./helpers/db");
const pool = adminPool; // fixture queries use the owner role; the app uses rman_app

let managerToken;
let cashierToken;
let restaurantId;
let monthlyStaffId;
let hourlyStaffId;
let monthlyShiftId;
let hourlyShiftId;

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

// Put the shift in the middle of today's Riyadh day (10:00 local) so the whole
// window stays inside the report day at any UTC hour.
async function closedShift(staffId, hours) {
  const res = await pool.query(
    `INSERT INTO shifts
       (restaurant_id, staff_id, opened_at, closed_at, opening_cash, expected_cash, counted_cash, status)
     VALUES ($1, $2,
       ((now() AT TIME ZONE 'Asia/Riyadh')::date + interval '10 hours') AT TIME ZONE 'Asia/Riyadh',
       ((now() AT TIME ZONE 'Asia/Riyadh')::date + interval '10 hours' + ($3 || ' hours')::interval) AT TIME ZONE 'Asia/Riyadh',
       0, 0, 0, 'closed')
     RETURNING id`,
    [restaurantId, staffId, String(hours)]
  );
  return res.rows[0].id;
}

beforeAll(async () => {
  await pool.query("SELECT 1");
  managerToken = await login("0502222222", "Admin@1234");
  cashierToken = await login("0503333333", "123456");

  const staff = await pool.query("SELECT restaurant_id FROM staff WHERE phone = $1", [
    "0502222222",
  ]);
  restaurantId = staff.rows[0].restaurant_id;

  const suffix = String(Date.now()).slice(-6);
  const monthly = await pool.query(
    `INSERT INTO staff (restaurant_id, name, phone, role, pin_hash, monthly_salary)
     VALUES ($1, $2, $3, 'waiter', 'x', 2400) RETURNING id`,
    [restaurantId, `موظف شهري ${suffix}`, `055${suffix}`]
  );
  monthlyStaffId = monthly.rows[0].id;

  const hourly = await pool.query(
    `INSERT INTO staff (restaurant_id, name, phone, role, pin_hash, hourly_rate)
     VALUES ($1, $2, $3, 'waiter', 'x', 15) RETURNING id`,
    [restaurantId, `موظف ساعة ${suffix}`, `056${suffix}`]
  );
  hourlyStaffId = hourly.rows[0].id;

  monthlyShiftId = await closedShift(monthlyStaffId, 4);
  hourlyShiftId = await closedShift(hourlyStaffId, 2);
});

afterAll(async () => {
  if (monthlyShiftId) await pool.query("DELETE FROM shifts WHERE id = $1", [monthlyShiftId]);
  if (hourlyShiftId) await pool.query("DELETE FROM shifts WHERE id = $1", [hourlyShiftId]);
  if (monthlyStaffId) await pool.query("DELETE FROM staff WHERE id = $1", [monthlyStaffId]);
  if (hourlyStaffId) await pool.query("DELETE FROM staff WHERE id = $1", [hourlyStaffId]);
  await pool.end();
});

describe("labour cost", () => {
  it("prices shift hours from the monthly salary and the hourly rate", async () => {
    const today = todayInRiyadh();
    const res = await request(app)
      .get(`/api/reports/daily-pl?from=${today}&to=${today}`)
      .set(auth(managerToken));

    expect(res.status).toBe(200);
    const staff = res.body.labor.by_staff;
    const monthly = staff.find((s) => s.id === monthlyStaffId);
    const hourly = staff.find((s) => s.id === hourlyStaffId);

    // 2400 / 240 paid hours = 10 an hour, over a 4 hour shift.
    expect(monthly.hours).toBe(4);
    expect(monthly.cost).toBe(40);
    // A direct hourly rate wins over the salary.
    expect(hourly.hours).toBe(2);
    expect(hourly.cost).toBe(30);
    expect(Number(res.body.labor.cost)).toBeGreaterThanOrEqual(70);
    expect(res.body.labor.hours_per_month).toBe(240);
    // Labour is restaurant-wide, so it never reads as a branch number.
    expect(res.body.labor.scope).toBe("restaurant");
    expect(res.body.labor.branch_id).toBeNull();
    expect(res.body.labor.net_after_labor).toBe(
      Number((res.body.net_profit - res.body.labor.cost).toFixed(2))
    );
  });

  it("uses the paid hours the restaurant sets", async () => {
    const today = todayInRiyadh();
    const before = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [
      restaurantId,
    ]);
    await pool.query(
      "UPDATE restaurants SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{labor_hours_per_month}', '200'::jsonb) WHERE id = $1",
      [restaurantId]
    );
    try {
      const res = await request(app)
        .get(`/api/reports/daily-pl?from=${today}&to=${today}`)
        .set(auth(managerToken));
      expect(res.status).toBe(200);
      expect(res.body.labor.hours_per_month).toBe(200);
      // 2400 / 200 = 12 an hour, over 4 hours.
      const monthly = res.body.labor.by_staff.find((s) => s.id === monthlyStaffId);
      expect(monthly.cost).toBe(48);
    } finally {
      await pool.query("UPDATE restaurants SET settings = $2 WHERE id = $1", [
        restaurantId,
        before.rows[0].settings,
      ]);
    }
  });

  it("keeps the labour block to management", async () => {
    const res = await request(app).get("/api/reports/daily-pl").set(auth(cashierToken));
    expect(res.status).toBe(403);
  });
});

"use strict";

const { handleError } = require("../lib/http-error");

const { pool } = require("../db/pool");
const bcrypt = require("bcryptjs");
const z = require("zod");

const ROLES = ["admin", "manager", "cashier", "waiter", "chef", "driver"];

const createSchema = z.object({
  name: z.string().trim().min(1, "name is required"),
  phone: z.string().trim().min(1, "phone is required"),
  role: z.enum(ROLES),
  password: z.string().min(6).optional(),
  pin: z.string().regex(/^\d{6}$/).optional(),
  monthly_salary: z.number().nonnegative().optional(),
  hired_at: z.string().trim().optional(),
  branch_id: z.string().guid().nullable().optional(),
  availability: z.any().optional(),
});

const updateSchema = z.object({
  name: z.string().trim().min(1).optional(),
  phone: z.string().trim().min(1).optional(),
  role: z.enum(ROLES).optional(),
  password: z.string().min(6).optional(),
  pin: z.string().regex(/^\d{6}$/).optional(),
  monthly_salary: z.number().nonnegative().optional(),
  hired_at: z.string().trim().optional(),
  is_active: z.boolean().optional(),
  branch_id: z.string().guid().nullable().optional(),
  availability: z.any().optional(),
});

// A staff member may only be assigned to a branch of their own restaurant.
// Returns false only when an actual branch id is supplied and unknown.
async function branchBelongsToRestaurant(restaurantId, branchId) {
  if (!branchId) return true;
  const result = await pool.query(
    "SELECT 1 FROM branches WHERE id = $1 AND restaurant_id = $2",
    [branchId, restaurantId]
  );
  return result.rows.length > 0;
}

async function listStaff(req, res) {
  try {
    const result = await pool.query(
      `SELECT s.id, s.name, s.phone, s.role, s.monthly_salary, s.hired_at, s.branch_id,
              b.name AS branch_name, s.last_login_at, s.is_active, s.created_at, s.availability
         FROM staff s
         LEFT JOIN branches b ON b.id = s.branch_id
        WHERE s.restaurant_id = $1 ORDER BY s.name`,
      [req.restaurant_id]
    );
    res.json({ staff: result.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function createStaff(req, res) {
  const result = createSchema.safeParse(req.body);
  if (!result.success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid input", details: result.error.format() } });
  }
  const data = result.data;
  if (!data.password && !data.pin) {
    return res.status(400).json({ error: { code: "validation_error", message: "password or pin is required" } });
  }
  // Only an admin may create another admin; a manager must not be able to
  // grant a role above their own.
  if (data.role === "admin" && req.user.role !== "admin") {
    return res.status(403).json({ error: { code: "forbidden", message: "only an admin can create an admin" } });
  }
  if (!(await branchBelongsToRestaurant(req.restaurant_id, data.branch_id))) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
  }
  try {
    const password_hash = data.password ? await bcrypt.hash(data.password, 10) : null;
    const pin_hash = data.pin ? await bcrypt.hash(data.pin, 10) : null;
    const insert = await pool.query(
      `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, pin_hash, monthly_salary, hired_at, is_active, branch_id, availability)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE,$9,$10)
       RETURNING id, name, phone, role, monthly_salary, hired_at, is_active, branch_id, availability, created_at`,
      [req.restaurant_id, data.name, data.phone, data.role, password_hash, pin_hash, data.monthly_salary || null, data.hired_at || null, data.branch_id || null, data.availability ? JSON.stringify(data.availability) : null]
    );
    res.status(201).json({ staff: insert.rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: { code: "conflict", message: "phone already in use" } });
    }
    handleError(res, err, req);
  }
}

async function updateStaff(req, res) {
  const { id } = req.params;
  const result = updateSchema.safeParse(req.body);
  if (!result.success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid input", details: result.error.format() } });
  }
  const data = result.data;
  if (!(await branchBelongsToRestaurant(req.restaurant_id, data.branch_id))) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
  }
  // A manager may manage staff below them, but must not promote anyone to
  // admin or change an existing admin (that would be privilege escalation).
  if (req.user.role !== "admin") {
    if (data.role === "admin") {
      return res.status(403).json({ error: { code: "forbidden", message: "only an admin can grant the admin role" } });
    }
    const target = await pool.query(
      "SELECT role FROM staff WHERE id = $1 AND restaurant_id = $2",
      [id, req.restaurant_id]
    );
    if (target.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "staff not found" } });
    }
    if (target.rows[0].role === "admin") {
      return res.status(403).json({ error: { code: "forbidden", message: "only an admin can modify an admin" } });
    }
  }
  const fields = [];
  const values = [];
  let idx = 1;
  const setField = (col, val) => {
    fields.push(`${col} = $${idx}`);
    values.push(val);
    idx++;
  };
  if (data.name !== undefined) setField("name", data.name);
  if (data.phone !== undefined) setField("phone", data.phone);
  if (data.role !== undefined) setField("role", data.role);
  if (data.monthly_salary !== undefined) setField("monthly_salary", data.monthly_salary);
  if (data.hired_at !== undefined) setField("hired_at", data.hired_at || null);
  if (data.is_active !== undefined) setField("is_active", data.is_active);
  if (data.branch_id !== undefined) setField("branch_id", data.branch_id || null);
  if (data.availability !== undefined) setField("availability", data.availability ? JSON.stringify(data.availability) : null);
  if (data.password) setField("password_hash", await bcrypt.hash(data.password, 10));
  if (data.pin) setField("pin_hash", await bcrypt.hash(data.pin, 10));

  if (fields.length === 0) {
    return res.status(400).json({ error: { code: "validation_error", message: "no fields to update" } });
  }
  fields.push("updated_at = now()");
  values.push(id, req.restaurant_id);

  try {
    const update = await pool.query(
      `UPDATE staff SET ${fields.join(", ")}
        WHERE id = $${idx} AND restaurant_id = $${idx + 1}
        RETURNING id, name, phone, role, monthly_salary, hired_at, is_active, branch_id, availability, created_at, updated_at`,
      values
    );
    if (update.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "staff not found" } });
    }
    res.json({ staff: update.rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: { code: "conflict", message: "phone already in use" } });
    }
    handleError(res, err, req);
  }
}

async function deleteStaff(req, res) {
  const { id } = req.params;
  try {
    const result = await pool.query(
      `UPDATE staff SET is_active = FALSE, updated_at = now()
        WHERE id = $1 AND restaurant_id = $2 RETURNING id`,
      [id, req.restaurant_id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "staff not found" } });
    }
    res.json({ message: "staff deactivated" });
  } catch (err) {
    handleError(res, err, req);
  }
}

// ---- schedules ----
async function listSchedules(req, res) {
  const { week } = req.query;
  const params = [req.restaurant_id];
  let weekFilter = "";
  if (week) {
    params.push(week);
    weekFilter = ` AND s.work_date >= $${params.length}::date AND s.work_date < ($${params.length}::date + interval '7 days')`;
  }
  try {
    const result = await pool.query(
      `SELECT s.id, s.staff_id, st.name AS staff_name, s.work_date, s.start_time, s.end_time, s.role, s.notes
         FROM schedules s JOIN staff st ON st.id = s.staff_id
         WHERE s.restaurant_id = $1${weekFilter} ORDER BY s.work_date, s.start_time`,
      params
    );
    res.json({ schedules: result.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function createSchedule(req, res) {
  const schema = z.object({
    staff_id: z.string().guid(),
    work_date: z.string().trim().min(1),
    start_time: z.string().trim().min(1),
    end_time: z.string().trim().min(1),
    role: z.string().trim().optional(),
    notes: z.string().trim().optional(),
  });
  const result = schema.safeParse(req.body);
  if (!result.success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid input", details: result.error.format() } });
  }
  const data = result.data;
  try {
    const staffCheck = await pool.query(
      "SELECT 1 FROM staff WHERE id = $1 AND restaurant_id = $2",
      [data.staff_id, req.restaurant_id]
    );
    if (staffCheck.rows.length === 0) {
      return res.status(400).json({ error: { code: "validation_error", message: "staff not in this restaurant" } });
    }
    const insert = await pool.query(
      `INSERT INTO schedules (restaurant_id, staff_id, work_date, start_time, end_time, role, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING id, staff_id, work_date, start_time, end_time, role, notes`,
      [req.restaurant_id, data.staff_id, data.work_date, data.start_time, data.end_time, data.role || null, data.notes || null, req.user.sub]
    );
    res.status(201).json({ schedule: insert.rows[0] });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function deleteSchedule(req, res) {
  const { id } = req.params;
  try {
    const result = await pool.query(
      "DELETE FROM schedules WHERE id = $1 AND restaurant_id = $2 RETURNING id",
      [id, req.restaurant_id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "schedule not found" } });
    }
    res.json({ message: "schedule deleted" });
  } catch (err) {
    handleError(res, err, req);
  }
}

// ---- attendance ----
async function checkIn(req, res) {
  const { id } = req.params;
  const { schedule_id, notes } = req.body || {};
  if (!["admin", "manager"].includes(req.user.role) && req.user.sub !== id) {
    return res.status(403).json({ error: { code: "forbidden", message: "you can only check in yourself" } });
  }
  try {
    const staffCheck = await pool.query(
      "SELECT id FROM staff WHERE id = $1 AND restaurant_id = $2 AND is_active = TRUE",
      [id, req.restaurant_id]
    );
    if (staffCheck.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "staff not found" } });
    }
    if (schedule_id) {
      const scheduleCheck = await pool.query(
        "SELECT 1 FROM schedules WHERE id = $1 AND staff_id = $2 AND restaurant_id = $3",
        [schedule_id, id, req.restaurant_id]
      );
      if (scheduleCheck.rows.length === 0) {
        return res.status(400).json({ error: { code: "validation_error", message: "schedule not found for this staff member" } });
      }
    }
    const insert = await pool.query(
      `INSERT INTO attendance (restaurant_id, staff_id, schedule_id, notes)
       VALUES ($1,$2,$3,$4) RETURNING id, staff_id, work_date, check_in, status`,
      [req.restaurant_id, id, schedule_id || null, notes || null]
    );
    res.status(201).json({ attendance: insert.rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: { code: "conflict", message: "open attendance already exists" } });
    }
    handleError(res, err, req);
  }
}

async function checkOut(req, res) {
  const { id } = req.params;
  if (!["admin", "manager"].includes(req.user.role) && req.user.sub !== id) {
    return res.status(403).json({ error: { code: "forbidden", message: "you can only check out yourself" } });
  }
  try {
    const result = await pool.query(
      `UPDATE attendance SET check_out = now(), updated_at = now()
        WHERE staff_id = $1 AND restaurant_id = $2 AND check_out IS NULL
        RETURNING id, staff_id, check_in, check_out`,
      [id, req.restaurant_id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "no open attendance" } });
    }
    res.json({ attendance: result.rows[0] });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function getAttendance(req, res) {
  const { id } = req.params;
  const { month } = req.query;
  const params = [id, req.restaurant_id];
  let monthFilter = "";
  if (month) {
    params.push(month);
    monthFilter = ` AND to_char(work_date, 'YYYY-MM') = $${params.length}`;
  }
  try {
    const result = await pool.query(
      `SELECT id, work_date, check_in, check_out, status, minutes_late, notes
         FROM attendance WHERE staff_id = $1 AND restaurant_id = $2${monthFilter} ORDER BY work_date DESC`,
      params
    );
    res.json({ attendance: result.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function getPayroll(req, res) {
  const { month } = req.query;
  if (!month) {
    return res.status(400).json({ error: { code: "validation_error", message: "month query param required (YYYY-MM)" } });
  }
  try {
    const result = await pool.query(
      `SELECT s.id, s.name, s.role, s.monthly_salary,
              COUNT(a.id)::int AS days_present,
              COALESCE(SUM(EXTRACT(EPOCH FROM (a.check_out - a.check_in))/3600), 0) AS hours_worked
         FROM staff s
         LEFT JOIN attendance a ON a.staff_id = s.id
            AND to_char(a.work_date, 'YYYY-MM') = $2
         WHERE s.restaurant_id = $1 AND s.is_active = TRUE
         GROUP BY s.id
         ORDER BY s.name`,
      [req.restaurant_id, month]
    );
    res.json({ payroll: result.rows, month });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function exportPayroll(req, res) {
  const { month } = req.query;
  if (!month) {
    return res.status(400).json({ error: { code: "validation_error", message: "month query param required (YYYY-MM)" } });
  }
  try {
    const result = await pool.query(
      `SELECT s.id, s.name, s.role, s.monthly_salary,
              COUNT(a.id)::int AS days_present,
              COALESCE(SUM(EXTRACT(EPOCH FROM (a.check_out - a.check_in))/3600), 0) AS hours_worked
         FROM staff s
         LEFT JOIN attendance a ON a.staff_id = s.id
            AND to_char(a.work_date, 'YYYY-MM') = $2
         WHERE s.restaurant_id = $1 AND s.is_active = TRUE
         GROUP BY s.id
         ORDER BY s.name`,
      [req.restaurant_id, month]
    );
    const esc = (v) => {
      const str = String(v == null ? "" : v);
      return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
    };
    const header = "name,role,days_present,hours_worked,monthly_salary";
    const lines = result.rows.map((r) =>
      [esc(r.name), esc(r.role), r.days_present, Number(r.hours_worked).toFixed(2), r.monthly_salary == null ? "" : Number(r.monthly_salary).toFixed(2)].join(",")
    );
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="attendance-${month}.csv"`);
    res.send([header, ...lines].join("\n"));
  } catch (err) {
    handleError(res, err, req);
  }
}

async function suggestSchedule(req, res) {
  const restaurantId = req.restaurant_id;
  const from = req.query.from;
  const to = req.query.to;
  if (!from || !to) {
    return res.status(400).json({ error: { code: "validation_error", message: "from and to (YYYY-MM-DD) are required" } });
  }
  const throughput = Number((req.restaurant && req.restaurant.settings && req.restaurant.settings.orders_per_staff_per_hour) || 6) || 6;
  try {
    // Historical demand: average orders per hour-of-day over the last 8 weeks.
    const demandRes = await pool.query(
      `SELECT EXTRACT(DOW FROM o.created_at)::int AS dow,
              EXTRACT(HOUR FROM o.created_at)::int AS hr,
              COUNT(*)::int AS orders
         FROM orders o
        WHERE o.restaurant_id = $1
          AND o.created_at >= now() - interval '8 weeks'
        GROUP BY 1, 2`,
      [restaurantId]
    );
    const demand = new Map();
    for (const r of demandRes.rows) demand.set(`${r.dow}-${r.hr}`, Number(r.orders) / 8);

    const staffRes = await pool.query(
      `SELECT id, name, role, monthly_salary, hourly_rate, availability
         FROM staff WHERE restaurant_id = $1 AND is_active = TRUE`,
      [restaurantId]
    );
    const staff = staffRes.rows;
    const hoursPerMonth = 240;
    const rateOf = (s) => (s.hourly_rate != null ? Number(s.hourly_rate) : (s.monthly_salary != null ? Number(s.monthly_salary) / hoursPerMonth : 0));

    // Build per-day suggestions.
    const days = [];
    const start = new Date(from + "T00:00:00");
    const end = new Date(to + "T00:00:00");
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const iso = d.toISOString().slice(0, 10);
      const dow = d.getDay();
      const hours = [];
      let dayStaffHours = 0;
      let dayCost = 0;
      for (let h = 0; h < 24; h++) {
        const avgOrders = demand.get(`${dow}-${h}`) || 0;
        const needed = avgOrders > 0 ? Math.max(1, Math.ceil(avgOrders / throughput)) : 0;
        hours.push({ hour: h, avg_orders: Math.round(avgOrders * 10) / 10, suggested_staff: needed });
        dayStaffHours += needed;
      }
      // Estimate cost: use cheapest available rate * suggested hours (rough).
      const rates = staff.map(rateOf).filter((r) => r > 0).sort((a, b) => a - b);
      const baseRate = rates.length ? rates[0] : 0;
      dayCost = dayStaffHours * baseRate;
      days.push({ date: iso, dow, hours, suggested_staff_hours: dayStaffHours, estimated_labor_cost: Math.round(dayCost * 100) / 100 });
    }
    res.json({ from, to, throughput_orders_per_staff_per_hour: throughput, days, staff_count: staff.length });
  } catch (err) {
    handleError(res, err, req);
  }
}

module.exports = {
  listStaff,
  createStaff,
  updateStaff,
  deleteStaff,
  listSchedules,
  createSchedule,
  deleteSchedule,
  checkIn,
  checkOut,
  getAttendance,
  getPayroll,
  exportPayroll,
  suggestSchedule,
};
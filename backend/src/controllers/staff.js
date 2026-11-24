"use strict";

const bcrypt = require("bcryptjs");

const { pool } = require("../db/pool");
const { withTransaction } = require("../db/tx");
const { badRequest, notFound, conflict, forbidden } = require("../lib/http-error");
const { onDuplicate } = require("../lib/pg-errors");

const PRIVILEGED = ["admin", "manager"];
const COST = 12;

// الراتب بيانات حساسة: يراها ويعدّلها الأدمن فقط
const columns = (actor) => `id, name, phone, role, is_active, hired_at, last_login_at,
  ${actor.role === "admin" ? "monthly_salary" : "NULL::numeric AS monthly_salary"},
  (password_hash IS NOT NULL) AS has_password, (pin_hash IS NOT NULL) AS has_pin`;

// حسابات الأدمن/المدير يديرها الأدمن فقط (يمنع تصعيد الصلاحيات)
function assertCanManage(actor, role) {
  if (PRIVILEGED.includes(role) && actor.role !== "admin") throw forbidden("only an admin can manage admin and manager accounts");
}

async function otherActiveAdmins(client, restaurantId, exceptId) {
  const { rows } = await client.query(
    "SELECT COUNT(*)::int AS n FROM staff WHERE restaurant_id = $1 AND role = 'admin' AND is_active AND id <> $2",
    [restaurantId, exceptId]
  );
  return rows[0].n;
}

const revokeSessions = (client, staffId, reason) =>
  client.query("UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = $2 WHERE staff_id = $1 AND revoked_at IS NULL", [staffId, reason]);

// ── GET /api/staff ───────────────────────────────────────────────────────────
async function listStaff(req, res) {
  const where = ["restaurant_id = $1"];
  const params = [req.restaurant_id];
  if (req.query.role) { params.push(req.query.role); where.push(`role = $${params.length}`); }
  if (req.query.active) { params.push(req.query.active === "true"); where.push(`is_active = $${params.length}`); }
  const { rows } = await pool.query(`SELECT ${columns(req.user)} FROM staff WHERE ${where.join(" AND ")} ORDER BY is_active DESC, role, name`, params);
  res.json({ staff: rows });
}

// ── POST /api/staff ──────────────────────────────────────────────────────────
async function createStaff(req, res) {
  const b = req.body;
  assertCanManage(req.user, b.role);
  if (b.monthly_salary !== undefined && req.user.role !== "admin") throw forbidden("only an admin can set salaries");

  const [passwordHash, pinHash] = await Promise.all([b.password ? bcrypt.hash(b.password, COST) : null, b.pin ? bcrypt.hash(b.pin, COST) : null]);
  const { rows } = await onDuplicate(
    pool.query(
      `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, pin_hash, monthly_salary, hired_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [req.restaurant_id, b.name, b.phone, b.role, passwordHash, pinHash, b.monthly_salary ?? null, b.hired_at ?? null]
    ),
    "a staff member with this phone already exists"
  );
  const { rows: created } = await pool.query(`SELECT ${columns(req.user)} FROM staff WHERE id = $1`, [rows[0].id]);
  res.status(201).json({ staff: created[0] });
}

// ── PATCH /api/staff/:id ─────────────────────────────────────────────────────
async function updateStaff(req, res) {
  const b = req.body;
  const out = await withTransaction(async (client) => {
    const { rows } = await client.query("SELECT * FROM staff WHERE id = $1 AND restaurant_id = $2 FOR UPDATE", [req.params.id, req.restaurant_id]);
    const target = rows[0];
    if (!target) throw notFound("staff member not found");
    // تعديل النفس: اسم/جوال/كلمة سر مسموح، أما الدور والتعطيل فلا. تعديل الغير يخضع لقاعدة الأدمن/المدير.
    const self = target.id === req.user.sub;
    if (self && (b.role || b.is_active === false)) throw badRequest("you cannot change your own role or deactivate yourself");
    if (!self) assertCanManage(req.user, target.role);
    if (b.role) assertCanManage(req.user, b.role);
    if (b.monthly_salary !== undefined && req.user.role !== "admin") throw forbidden("only an admin can change salaries");

    const losingAdmin = target.role === "admin" && target.is_active && ((b.role && b.role !== "admin") || b.is_active === false);
    if (losingAdmin && !(await otherActiveAdmins(client, req.restaurant_id, target.id))) {
      throw conflict("cannot remove the last active admin", "last_admin");
    }
    if (b.is_active === false) {
      const shift = await client.query("SELECT 1 FROM shifts WHERE staff_id = $1 AND status = 'open' LIMIT 1", [target.id]);
      if (shift.rows[0]) throw conflict("close this employee's open shift first", "shift_open");
    }

    const sets = [];
    const values = [target.id];
    const set = (col, val) => { values.push(val); sets.push(`${col} = $${values.length}`); };
    for (const k of ["name", "phone", "role", "monthly_salary", "hired_at", "is_active"]) if (b[k] !== undefined) set(k, b[k]);
    if (b.password) set("password_hash", await bcrypt.hash(b.password, COST));
    if (b.pin) set("pin_hash", await bcrypt.hash(b.pin, COST));
    if (!sets.length) throw badRequest("no fields to update");

    const nextRole = b.role || target.role;
    if (PRIVILEGED.includes(nextRole) && !target.password_hash && !b.password) throw badRequest("admin/manager accounts need a password");

    await onDuplicate(client.query(`UPDATE staff SET ${sets.join(", ")} WHERE id = $1`, values), "a staff member with this phone already exists");
    // تغيير بيانات الدخول أو الدور أو التعطيل يُنهي كل جلساته الحالية
    if (b.password || b.pin || b.role || b.is_active === false) await revokeSessions(client, target.id, "admin");
    return (await client.query(`SELECT ${columns(req.user)} FROM staff WHERE id = $1`, [target.id])).rows[0];
  });
  res.json({ staff: out });
}

// ── DELETE /api/staff/:id — تعطيل (لا حذف: تاريخ الطلبات والورديات يبقى) ─────
async function deactivateStaff(req, res) {
  req.body = { is_active: false };
  return updateStaff(req, res);
}

module.exports = { listStaff, createStaff, updateStaff, deactivateStaff };

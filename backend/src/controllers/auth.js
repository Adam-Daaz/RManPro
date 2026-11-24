"use strict";

const bcrypt = require("bcryptjs");

const { pool } = require("../db/pool");
const { startSession, rotateSession, revokeSession } = require("../services/auth-session");

// hash وهمي لموازنة زمن الاستجابة عند رقم غير موجود (يمنع كشف الأرقام المسجّلة).
const DUMMY_HASH = "$2b$10$z07s7V8PUuBwal5UzEU2BuFu/Ddsw1f6Q0JGth1bknch7NpNnxSpy";

const unauthenticated = (res, message = "invalid credentials") =>
  res.status(401).json({ error: { code: "unauthenticated", message } });

/**
 * POST /api/auth/login — Body: { phone, password }
 * `password` يقبل كلمة السر (admin/manager) أو الـ PIN (cashier/waiter/chef/driver).
 */
async function login(req, res) {
  const { phone, password } = req.body;

  const { rows } = await pool.query(
    `SELECT id, name, phone, role, restaurant_id, password_hash, pin_hash
       FROM staff WHERE phone = $1 AND is_active = true`,
    [phone]
  );

  let user = null;
  for (const candidate of rows) {
    const hashes = [candidate.password_hash, candidate.pin_hash].filter(Boolean);
    for (const hash of hashes) {
      if (await bcrypt.compare(password, hash)) {
        user = candidate;
        break;
      }
    }
    if (user) break;
  }

  if (!user) {
    await bcrypt.compare(password, DUMMY_HASH);
    return unauthenticated(res);
  }

  const tokens = await startSession(user, { userAgent: req.get("user-agent"), ip: req.ip });
  await pool.query("UPDATE staff SET last_login_at = now() WHERE id = $1", [user.id]);

  res.json({
    ...tokens,
    user: {
      id: user.id,
      name: user.name,
      phone: user.phone,
      role: user.role,
      restaurant_id: user.restaurant_id,
    },
  });
}

/** POST /api/auth/refresh — Body: { refresh_token } */
async function refresh(req, res) {
  const { refresh_token: refreshToken } = req.body || {};
  if (!refreshToken) {
    return res.status(400).json({
      error: { code: "validation_error", message: "refresh_token is required" },
    });
  }
  try {
    res.json(await rotateSession(refreshToken, { userAgent: req.get("user-agent"), ip: req.ip }));
  } catch (err) {
    if (err.status === 401) return unauthenticated(res, err.message);
    throw err;
  }
}

/** POST /api/auth/logout — Body: { refresh_token } (اختياري) */
async function logout(req, res) {
  const { refresh_token: refreshToken } = req.body || {};
  if (refreshToken) await revokeSession(refreshToken);
  res.status(204).send();
}

module.exports = { login, refresh, logout };

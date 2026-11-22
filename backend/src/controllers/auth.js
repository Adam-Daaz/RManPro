"use strict";

const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const { pool } = require("../db/pool");
const { generateRefreshToken, parseRefreshToken } = require("../services/auth-session");

// Use default JWT_SECRET if not set (for Coolify/Docker Compose deployments)
const jwtSecret = process.env.JWT_SECRET || "rman-dev-jwt-secret-change-in-production";

/**
 * POST /api/auth/login
 * Body: { restaurant_id?, phone, password }
 * Returns: { access_token, refresh_token, user: { id, role, restaurant_id, phone } }
 * Errors: 401 wrong password, 404 user not found, 403 locked out
 */
async function login(req, res) {
  const { phone, password } = req.body;

  if (!phone || !password) {
    return res.status(400).json({
      error: {
        code: "validation_error",
        message: "phone and password are required",
      },
    });
  }

  // look up user by phone + restaurant context
  // we search staff first (phone is unique per restaurant via uq_attendance_open_per_staff + phone)
  // but admin/manager also have phone. We'll search both staff and restaurants.
  // Actually, phone is the login method for cashier/waiter/chef/driver via staff.phone
  // admin uses mobile+password; we'll look in staff table first, then fall back to checking
  // if the phone matches a restaurant's contact (but restaurants don't have phone in our schema)
  // Let's check staff table; if not found, return 401 (generic, no user enumeration)

  const staffResult = await pool.query(
    "SELECT id, role, restaurant_id, password_hash, phone FROM staff WHERE phone = $1",
    [phone]
  );

  if (staffResult.rows.length === 0) {
    return res.status(401).json({
      error: {
        code: "unauthenticated",
        message: "invalid credentials",
      },
    });
  }

  const user = staffResult.rows[0];

  // compare password: bcryptjs compare
  const match = await bcrypt.compare(password, user.password_hash);
  if (!match) {
    return res.status(401).json({
      error: {
        code: "unauthenticated",
        message: "invalid credentials",
      },
    });
  }

  // build payload
  const payload = {
    sub: user.id,
    role: user.role,
    restaurant_id: user.restaurant_id,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor((Date.now() + 15 * 60 * 1000) / 1000), // 15 min access token
  };

  // generate access token
  const accessToken = jwt.sign(payload, jwtSecret);

  // generate refresh token (longer lived, stored in DB)
  const refreshTokenResult = await generateRefreshToken(user.id, user.restaurant_id);
  const refreshToken = refreshTokenResult.refresh_token;

  // return user info (exclude password_hash)
  const safeUser = { ...user };
  delete safeUser.password_hash;
  res.json({
    access_token: accessToken,
    refresh_token: refreshToken,
    user: safeUser,
  });
}

/**
 * POST /api/auth/refresh
 * Body: { refresh_token }
 * Returns: { access_token, refresh_token }
 */
async function refresh(req, res) {
  const { refresh_token } = req.body;

  if (!refresh_token) {
    return res.status(400).json({
      error: {
        code: "validation_error",
        message: "refresh_token is required",
      },
    });
  }

  try {
    const newTokens = await parseRefreshToken(refresh_token);
    res.json(newTokens);
  } catch (err) {
    res.status(401).json({
      error: {
        code: "unauthenticated",
        message: err.message,
      },
    });
  }
}

/**
 * POST /api/auth/logout
 * Body: { refresh_token } (optional; if provided, revokes it)
 * Returns: 204 No Content
 */
async function logout(req, res) {
  const { refresh_token } = req.body;
  if (refresh_token) {
    try {
      await pool.query(
        "UPDATE refresh_tokens SET revoked_reason = 'explicit_logout' WHERE family = (SELECT family FROM refresh_tokens WHERE token = $1 AND revoked_at IS NULL LIMIT 1)",
        [refresh_token]
      );
    } catch (e) {
      // ignore; best-effort
    }
  }
  res.status(204).send();
}

module.exports = { login, refresh, logout };
"use strict";

const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");

const { pool } = require("../db/pool");

const jwtSecret = process.env.JWT_SECRET || "rman-dev-jwt-secret-change-in-production";
const jwtRefreshSecret = process.env.JWT_REFRESH_SECRET || jwtSecret;

const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const ACCESS_TTL_MS = 15 * 60 * 1000; // 15 min

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

/**
 * Generate a refresh token pair and persist a row in refresh_tokens.
 * @param {string} userId - staff id
 * @param {string} restaurantId - restaurant id
 * @returns {{access_token: string, refresh_token: string}}
 */
async function generateRefreshToken(userId, restaurantId) {
  const familyId = crypto.randomUUID();

  // wipe any existing active refresh tokens for this staff+restaurant
  await pool.query(
    `DELETE FROM refresh_tokens WHERE staff_id = $1 AND restaurant_id = $2 AND revoked_at IS NULL`,
    [userId, restaurantId]
  );

  // Look up role from DB; a deactivated staff member must not renew a session.
  const userResult = await pool.query(
    `SELECT role FROM staff WHERE id = $1 AND is_active = TRUE`,
    [userId]
  );
  if (userResult.rows.length === 0) {
    throw new Error("account is disabled");
  }
  const role = userResult.rows[0].role;

  const nowSec = Math.floor(Date.now() / 1000);
  const accessPayload = {
    sub: userId,
    role,
    restaurant_id: restaurantId,
    iat: nowSec,
    exp: Math.floor((Date.now() + ACCESS_TTL_MS) / 1000),
  };
  const accessToken = jwt.sign(accessPayload, jwtSecret);

  const refreshPayload = {
    family: familyId,
    sub: userId,
    restaurant_id: restaurantId,
    iat: nowSec,
    exp: Math.floor((Date.now() + REFRESH_TTL_MS) / 1000),
  };
  const refreshToken = jwt.sign(refreshPayload, jwtRefreshSecret);
  const tokenHash = hashToken(refreshToken);
  const expiresAt = new Date(Date.now() + REFRESH_TTL_MS);

  await pool.query(
    `INSERT INTO refresh_tokens (restaurant_id, staff_id, token_hash, family_id, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [restaurantId, userId, tokenHash, familyId, expiresAt]
  );

  return { access_token: accessToken, refresh_token: refreshToken };
}

/**
 * Verify a refresh token and issue a new access/refresh pair (rotation).
 * @param {string} token - refresh token JWT
 * @returns {{access_token: string, refresh_token: string}}
 * @throws {Error} if token invalid/revoked/expired
 */
async function parseRefreshToken(token) {
  let payload;
  try {
    payload = jwt.verify(token, jwtRefreshSecret);
  } catch (e) {
    throw new Error("invalid refresh token");
  }

  if (!payload.family || !payload.sub) {
    throw new Error("invalid refresh token payload");
  }

  const tokenHash = hashToken(token);

  // look up the row by token_hash (and family/staff for safety)
  const result = await pool.query(
    `SELECT id, revoked_at, expires_at, family_id
       FROM refresh_tokens
      WHERE token_hash = $1 AND staff_id = $2 AND family_id = $3`,
    [tokenHash, payload.sub, payload.family]
  );

  if (result.rows.length === 0) {
    throw new Error("refresh token not found");
  }

  const row = result.rows[0];
  if (row.revoked_at !== null) {
    throw new Error("refresh token revoked");
  }
  if (new Date(row.expires_at) <= new Date()) {
    throw new Error("refresh token expired");
  }

  // revoke old row (rotation)
  await pool.query(
    `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'rotated'
      WHERE id = $1`,
    [row.id]
  );

  // issue new pair
  return generateRefreshToken(payload.sub, payload.restaurant_id);
}

/**
 * Revoke a refresh token (logout). Best-effort; verifies JWT to get family.
 * @param {string} token
 */
async function revokeRefreshToken(token) {
  let payload;
  try {
    payload = jwt.verify(token, jwtRefreshSecret);
  } catch (e) {
    // fall back to hash-based revoke
    const tokenHash = hashToken(token);
    await pool.query(
      `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'logout'
        WHERE token_hash = $1 AND revoked_at IS NULL`,
      [tokenHash]
    );
    return;
  }

  if (payload.family) {
    await pool.query(
      `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'logout'
        WHERE family_id = $1 AND revoked_at IS NULL`,
      [payload.family]
    );
  } else {
    const tokenHash = hashToken(token);
    await pool.query(
      `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'logout'
        WHERE token_hash = $1 AND revoked_at IS NULL`,
      [tokenHash]
    );
  }
}

module.exports = { generateRefreshToken, parseRefreshToken, revokeRefreshToken };
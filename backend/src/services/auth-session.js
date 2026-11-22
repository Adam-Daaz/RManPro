"use strict";

const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");

const { pool } = require("../db/pool");

// Use default JWT_SECRET if not set (for Coolify/Docker Compose deployments)
const jwtSecret = process.env.JWT_SECRET || "rman-dev-jwt-secret-change-in-production";

/**
 * Generate a refresh token pair:
 * - Insert a row in refresh_tokens with family, user_id, restaurant_id
 * - Return a short-lived access token + the refresh token string
 * @param {string} userId - staff id
 * @param {string} restaurantId - restaurant id
 * @returns {{access_token: string, refresh_token: string}}
 */
async function generateRefreshToken(userId, restaurantId) {
  const family = crypto.randomUUID(); // one family per login session

  // wipe any existing refresh tokens for this user+restau (except already revoked)
  await pool.query(
    `DELETE FROM refresh_tokens WHERE user_id = $1 AND restaurant_id = $2 AND revoked_at IS NULL`,
    [userId, restaurantId]
  );

  // insert new refresh token row
  await pool.query(
    `INSERT INTO refresh_tokens (family, user_id, restaurant_id)
     VALUES ($1, $2, $3)`,
    [family, userId, restaurantId]
  );

  // look up user role from DB
  const userResult = await pool.query(
    `SELECT role FROM staff WHERE id = $1`,
    [userId]
  );
  const role = userResult.rows[0]?.role || "staff";

  // build access token payload (15 min TTL)
  const payload = {
    sub: userId,
    role: role,
    restaurant_id: restaurantId,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor((Date.now() + 15 * 60 * 1000) / 1000),
  };

  const accessToken = jwt.sign(payload, jwtSecret);

  // the refresh token string we return is the family (we'll look it up by family)
  // but conventionally we return a JWT refresh token too; however we store the family in DB
  // For simplicity, we'll return a short-lived JWT refresh token that also stores family in payload
  const refreshPayload = {
    family,
    sub: userId,
    restaurant_id: restaurantId,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor((Date.now() + 30 * 24 * 60 * 60 * 1000) / 1000), // 30 days
  };

  const refreshToken = jwt.sign(refreshPayload, jwtSecret);

  return { access_token: accessToken, refresh_token: refreshToken };
}

/**
 * Verify a refresh token and issue new access/refresh pair.
 * The refresh token is a JWT containing the `family` claim.
 * We look up the row, check it's not revoked, and issue a new pair.
 * @param {string} token - refresh token JWT
 * @returns {{access_token: string, refresh_token: string}}
 * @throws {Error} if token invalid/revoked
 */
async function parseRefreshToken(token) {
  let payload;
  try {
    payload = jwt.verify(token, jwtSecret);
  } catch (e) {
    throw new Error("invalid refresh token");
  }

  if (!payload.family || !payload.sub) {
    throw new Error("invalid refresh token payload");
  }

  // look up the row
  const result = await pool.query(
    `SELECT revoked_at FROM refresh_tokens WHERE family = $1 AND user_id = $2`,
    [payload.family, payload.sub]
  );

  if (result.rows.length === 0 || result.rows[0].revoked_at !== null) {
    throw new Error("refresh token revoked or expired");
  }

  // issue new pair
  return generateRefreshToken(payload.sub, payload.restaurant_id);
}

/**
 * Prune old expired revoked refresh tokens (call periodically or on login).
 * Keeps the table small.
 */
async function pruneOldRefreshTokens() {
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000; // 30 days ago
  await pool.query(
    `DELETE FROM refresh_tokens WHERE created_at < to_timestamp($1) OR (revoked_at IS NOT NULL AND revoked_at < to_timestamp($1))`,
    [cutoff / 1000]
  );
}

module.exports = { generateRefreshToken, parseRefreshToken, pruneOldRefreshTokens };
"use strict";

const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");

// Refresh tokens are looked up and rotated before/without an authenticated
// request context (login, refresh, logout), so these queries use systemPool.
const { systemPool } = require("../db/system-pool");
const { jwtSecret, jwtRefreshSecret } = require("../config");
const { isTenantArchived } = require("./tenant-status");

const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const ACCESS_TTL_MS = 15 * 60 * 1000; // 15 min

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

/**
 * Generate a refresh token pair and persist a row in refresh_tokens.
 *
 * `familyId` is passed back in during rotation so the whole chain shares one
 * family; a login starts a new one. Other devices' sessions are left alone.
 *
 * @param {string} userId - staff id
 * @param {string} restaurantId - restaurant id
 * @param {string} [familyId] - existing family when rotating
 * @returns {{access_token: string, refresh_token: string}}
 */
async function generateRefreshToken(userId, restaurantId, familyId) {
  const family = familyId || crypto.randomUUID();

  // Look up role from DB; a deactivated staff member must not renew a session.
  const userResult = await systemPool.query(
    `SELECT role FROM staff WHERE id = $1 AND is_active = TRUE AND restaurant_id = $2`,
    [userId, restaurantId]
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
    // A unique id keeps two rotations in the same second from producing the
    // same token string (and therefore the same stored hash).
    jti: crypto.randomUUID(),
    family,
    sub: userId,
    restaurant_id: restaurantId,
    iat: nowSec,
    exp: Math.floor((Date.now() + REFRESH_TTL_MS) / 1000),
  };
  const refreshToken = jwt.sign(refreshPayload, jwtRefreshSecret);
  const tokenHash = hashToken(refreshToken);
  const expiresAt = new Date(Date.now() + REFRESH_TTL_MS);

  await systemPool.query(
    `INSERT INTO refresh_tokens (restaurant_id, staff_id, token_hash, family_id, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [restaurantId, userId, tokenHash, family, expiresAt]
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

  // An archived tenant cannot renew a session. Check before rotating so the
  // caller keeps no fresh token after the archive.
  if (await isTenantArchived(payload.restaurant_id)) {
    const err = new Error("tenant is archived");
    err.code = "tenant_archived";
    throw err;
  }

  const tokenHash = hashToken(token);

  // look up the row by token_hash (and family/staff for safety)
  const result = await systemPool.query(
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
  await systemPool.query(
    `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'rotated'
      WHERE id = $1`,
    [row.id]
  );

  // issue new pair in the same family, so revoking the family works
  return generateRefreshToken(payload.sub, payload.restaurant_id, payload.family);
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
    await systemPool.query(
      `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'logout'
        WHERE token_hash = $1 AND revoked_at IS NULL`,
      [tokenHash]
    );
    return;
  }

  if (payload.family) {
    await systemPool.query(
      `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'logout'
        WHERE family_id = $1 AND revoked_at IS NULL`,
      [payload.family]
    );
  } else {
    const tokenHash = hashToken(token);
    await systemPool.query(
      `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'logout'
        WHERE token_hash = $1 AND revoked_at IS NULL`,
      [tokenHash]
    );
  }
}

module.exports = { generateRefreshToken, parseRefreshToken, revokeRefreshToken };
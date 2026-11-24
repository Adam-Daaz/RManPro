"use strict";

/**
 * جلسات الدخول — متوافقة مع جدول refresh_tokens (02_auth_migration.sql):
 *  - access token: JWT قصير (15 دقيقة) بدون حالة.
 *  - refresh token: نص عشوائي؛ يُخزَّن منه SHA-256 فقط (token_hash)، ويُدوَّر عند كل استخدام.
 *  - إعادة استخدام توكن قديم (مُدوَّر) = سرقة محتملة → تُبطَل العائلة كلها (family_id).
 */
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");

const { pool } = require("../db/pool");
const { jwtSecret } = require("../config");

const ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL_DAYS = 30;

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

function authError(message) {
  return Object.assign(new Error(message), { status: 401 });
}

function signAccessToken(user) {
  return jwt.sign(
    { sub: user.id, role: user.role, restaurant_id: user.restaurant_id },
    jwtSecret,
    { expiresIn: ACCESS_TTL_SECONDS }
  );
}

async function insertRefreshToken(db, user, familyId, meta) {
  const token = crypto.randomBytes(32).toString("hex");
  const { rows } = await db.query(
    `INSERT INTO refresh_tokens
       (restaurant_id, staff_id, token_hash, family_id, user_agent, ip, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(days => $7))
     RETURNING id`,
    [
      user.restaurant_id,
      user.id,
      sha256(token),
      familyId,
      meta.userAgent || null,
      meta.ip || null,
      REFRESH_TTL_DAYS,
    ]
  );
  return { token, id: rows[0].id };
}

/** جلسة جديدة بعد تسجيل دخول ناجح. user: { id, role, restaurant_id } */
async function startSession(user, meta = {}) {
  const { token } = await insertRefreshToken(pool, user, crypto.randomUUID(), meta);
  return { access_token: signAccessToken(user), refresh_token: token };
}

/** تدوير: يقبل refresh token صالحًا مرة واحدة فقط ويُصدر زوجًا جديدًا. */
async function rotateSession(oldToken, meta = {}) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT rt.id, rt.family_id, rt.revoked_at, rt.expires_at,
              s.id AS staff_id, s.role, s.restaurant_id, s.is_active
         FROM refresh_tokens rt
         JOIN staff s ON s.id = rt.staff_id
        WHERE rt.token_hash = $1
        FOR UPDATE OF rt`,
      [sha256(String(oldToken))]
    );
    const row = rows[0];

    if (!row) {
      await client.query("ROLLBACK");
      throw authError("invalid refresh token");
    }

    if (row.revoked_at) {
      await client.query(
        `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'reuse_detected'
          WHERE family_id = $1 AND revoked_at IS NULL`,
        [row.family_id]
      );
      await client.query("COMMIT");
      throw authError("refresh token reuse detected; please sign in again");
    }

    if (new Date(row.expires_at) <= new Date() || !row.is_active) {
      await client.query("ROLLBACK");
      throw authError("refresh token expired or account disabled");
    }

    const user = { id: row.staff_id, role: row.role, restaurant_id: row.restaurant_id };
    const next = await insertRefreshToken(client, user, row.family_id, meta);
    await client.query(
      `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'rotated', replaced_by = $2
        WHERE id = $1`,
      [row.id, next.id]
    );
    await client.query("COMMIT");
    return { access_token: signAccessToken(user), refresh_token: next.token };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** خروج: يُبطل عائلة التوكن كلها. */
async function revokeSession(token) {
  await pool.query(
    `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'logout'
      WHERE revoked_at IS NULL
        AND family_id = (SELECT family_id FROM refresh_tokens WHERE token_hash = $1)`,
    [sha256(String(token))]
  );
}

/** تنظيف دوري للتوكنات المنتهية منذ أكثر من 30 يومًا. */
async function pruneExpiredRefreshTokens() {
  await pool.query(`DELETE FROM refresh_tokens WHERE expires_at < now() - interval '30 days'`);
}

module.exports = { startSession, rotateSession, revokeSession, pruneExpiredRefreshTokens };

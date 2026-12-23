"use strict";

const bcrypt = require("bcryptjs");

const { pool } = require("../db/pool");
const mfa = require("../services/mfa");

const MAX_DEVICES = Number(process.env.MFA_MAX_DEVICES || 5);

async function passwordMatches(user, password) {
  for (const hash of [user.password_hash, user.pin_hash]) {
    if (hash && (await bcrypt.compare(password, hash))) return true;
  }
  return false;
}

async function enroll(req, res) {
  const userId = req.user.sub;
  const result = await pool.query(
    "SELECT id, phone, mfa_enabled, mfa_secret FROM staff WHERE id = $1 AND restaurant_id = $2 AND is_active = TRUE",
    [userId, req.restaurant_id]
  );
  if (result.rows.length === 0) return res.status(404).json({ error: { code: "not_found", message: "user not found" } });
  const user = result.rows[0];
  if (user.mfa_enabled) {
    return res.status(409).json({ error: { code: "conflict", message: "mfa already enabled" } });
  }
  const secret = mfa.generateSecret();
  await pool.query("UPDATE staff SET mfa_secret = $1, updated_at = now() WHERE id = $2 AND restaurant_id = $3", [mfa.encryptSecret(secret), userId, req.restaurant_id]);
  res.json({
    secret,
    otpauth_url: mfa.buildOtpAuthUrl(secret, user.phone || userId),
  });
}

async function verifyEnrollment(req, res) {
  const userId = req.user.sub;
  const code = (req.body || {}).code;
  const result = await pool.query(
    "SELECT mfa_secret FROM staff WHERE id = $1 AND restaurant_id = $2 AND is_active = TRUE",
    [userId, req.restaurant_id]
  );
  if (result.rows.length === 0) return res.status(404).json({ error: { code: "not_found", message: "user not found" } });
  const secret = mfa.decryptSecret(result.rows[0].mfa_secret);
  if (!secret) return res.status(400).json({ error: { code: "validation_error", message: "enrollment not started" } });
  if (!mfa.verifyTotp(secret, code)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid mfa code" } });
  }
  const recoveryCodes = mfa.generateRecoveryCodes();
  // One dedicated connection: pool.query() may run each statement on a different
  // connection, which would leave BEGIN/COMMIT wrapping nothing (or a connection
  // stuck inside an open transaction if a statement failed).
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "UPDATE staff SET mfa_enabled = TRUE, mfa_verified_at = now(), updated_at = now() WHERE id = $1 AND restaurant_id = $2",
      [userId, req.restaurant_id]
    );
    await client.query(
      `DELETE FROM mfa_recovery_codes rc
         USING staff s
        WHERE rc.staff_id = s.id AND rc.staff_id = $1 AND s.restaurant_id = $2`,
      [userId, req.restaurant_id]
    );
    for (const code of recoveryCodes) {
      await client.query(
        `INSERT INTO mfa_recovery_codes (staff_id, code_hash)
         SELECT s.id, $2 FROM staff s WHERE s.id = $1 AND s.restaurant_id = $3`,
        [userId, mfa.hashRecoveryCode(code), req.restaurant_id]
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  res.json({ message: "mfa enabled", recovery_codes: recoveryCodes });
}

async function disable(req, res) {
  const userId = req.user.sub;
  const { password, code } = req.body || {};
  const result = await pool.query(
    "SELECT password_hash, pin_hash, mfa_secret, mfa_enabled FROM staff WHERE id = $1 AND restaurant_id = $2 AND is_active = TRUE",
    [userId, req.restaurant_id]
  );
  if (result.rows.length === 0) return res.status(404).json({ error: { code: "not_found", message: "user not found" } });
  const user = result.rows[0];
  if (!user.mfa_enabled) {
    return res.status(400).json({ error: { code: "validation_error", message: "mfa not enabled" } });
  }
  if (!password || !(await passwordMatches(user, password))) {
    return res.status(401).json({ error: { code: "unauthenticated", message: "invalid password" } });
  }
  const secret = mfa.decryptSecret(user.mfa_secret);
  let ok = mfa.verifyTotp(secret, code);
  if (!ok) {
    const hash = mfa.hashRecoveryCode(code);
    const rc = await pool.query(
      "SELECT rc.id FROM mfa_recovery_codes rc JOIN staff s ON s.id = rc.staff_id WHERE rc.staff_id = $1 AND rc.code_hash = $2 AND rc.used_at IS NULL AND s.restaurant_id = $3",
      [userId, hash, req.restaurant_id]
    );
    if (rc.rows.length > 0) {
      ok = true;
      await pool.query(
        `UPDATE mfa_recovery_codes rc SET used_at = now()
           FROM staff s
          WHERE rc.id = $1 AND s.id = rc.staff_id AND s.restaurant_id = $2`,
        [rc.rows[0].id, req.restaurant_id]
      );
    }
  }
  if (!ok) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid mfa code" } });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "UPDATE staff SET mfa_secret = NULL, mfa_enabled = FALSE, mfa_verified_at = NULL, updated_at = now() WHERE id = $1 AND restaurant_id = $2",
      [userId, req.restaurant_id]
    );
    await client.query(
      `DELETE FROM mfa_recovery_codes rc
         USING staff s
        WHERE rc.staff_id = s.id AND rc.staff_id = $1 AND s.restaurant_id = $2`,
      [userId, req.restaurant_id]
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  res.json({ message: "mfa disabled" });
}

async function listDevices(req, res) {
  const userId = req.user.sub;
  const result = await pool.query(
    `SELECT id, device_id, device_name, last_seen_at, revoked_at, created_at
       FROM staff_devices WHERE staff_id = $1 AND restaurant_id = $2 ORDER BY last_seen_at DESC`,
    [userId, req.restaurant_id]
  );
  res.json({ devices: result.rows });
}

async function revokeDevice(req, res) {
  const userId = req.user.sub;
  const { id } = req.params;
  const result = await pool.query(
    "UPDATE staff_devices SET revoked_at = now() WHERE id = $1 AND staff_id = $2 AND restaurant_id = $3 RETURNING id",
    [id, userId, req.restaurant_id]
  );
  if (result.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "device not found" } });
  }
  res.json({ message: "device revoked" });
}

async function enforceDevice(client, userId, restaurantId, deviceId, deviceName) {
  if (!deviceId) return { ok: true };
  // upsert device
  const existing = await client.query(
    "SELECT id, revoked_at FROM staff_devices WHERE staff_id = $1 AND device_id = $2 AND restaurant_id = $3",
    [userId, deviceId, restaurantId]
  );
  if (existing.rows.length > 0) {
    if (existing.rows[0].revoked_at) {
      return { ok: false, status: 403, code: "device_revoked", message: "device is revoked" };
    }
    await client.query(
      "UPDATE staff_devices SET last_seen_at = now(), device_name = COALESCE($1, device_name) WHERE id = $2 AND restaurant_id = $3",
      [deviceName || null, existing.rows[0].id, restaurantId]
    );
    return { ok: true };
  }
  const countRes = await client.query(
    "SELECT COUNT(*)::int AS c FROM staff_devices WHERE staff_id = $1 AND restaurant_id = $2 AND revoked_at IS NULL",
    [userId, restaurantId]
  );
  if (countRes.rows[0].c >= MAX_DEVICES) {
    return { ok: false, status: 403, code: "device_limit", message: "too many active devices" };
  }
  await client.query(
    "INSERT INTO staff_devices (staff_id, restaurant_id, device_id, device_name) VALUES ($1,$2,$3,$4)",
    [userId, restaurantId, deviceId, deviceName || null]
  );
  return { ok: true };
}

module.exports = {
  enroll,
  verifyEnrollment,
  disable,
  listDevices,
  revokeDevice,
  enforceDevice,
  passwordMatches,
};
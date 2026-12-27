"use strict";

// Shared fixture for tests that need a platform operator.
//
// Operators now need MFA for /api/platform/login, so tests create an operator
// row with a known TOTP secret and send a fresh code on login. Each test file
// still owns its cleanup (deletePlatformOperator after its assertions).

const bcrypt = require("bcryptjs");
const request = require("supertest");
const mfa = require("../../src/services/mfa");
const { adminPool } = require("./db");

const DEFAULT_PASSWORD = "Operator@1234";

async function createPlatformOperator({
  phone,
  password = DEFAULT_PASSWORD,
  name = "Test Operator",
  mfaEnabled = true,
} = {}) {
  const hash = await bcrypt.hash(password, 10);
  const secret = mfa.generateSecret();
  const storedSecret = mfa.encryptSecret(secret);
  const res = await adminPool.query(
    `INSERT INTO platform_operators
       (name, phone, password_hash, mfa_secret, mfa_enabled, failed_login_attempts, locked_until)
     VALUES ($1, $2, $3, $4, $5, 0, NULL)
     ON CONFLICT (phone) DO UPDATE
       SET name = EXCLUDED.name,
           password_hash = EXCLUDED.password_hash,
           is_active = TRUE,
           mfa_secret = EXCLUDED.mfa_secret,
           mfa_enabled = EXCLUDED.mfa_enabled,
           mfa_verified_at = NULL,
           failed_login_attempts = 0,
           locked_until = NULL,
           updated_at = now()
     RETURNING id`,
    [name, phone, hash, storedSecret, Boolean(mfaEnabled)]
  );
  return { id: res.rows[0].id, phone, password, secret, mfaEnabled: Boolean(mfaEnabled) };
}

function mfaCode(operator) {
  return mfa.totpCode(operator.secret);
}

function loginPlatform(app, operator, overrides = {}) {
  const body = { phone: operator.phone, password: operator.password };
  if (operator.mfaEnabled !== false) body.mfa_code = mfaCode(operator);
  Object.assign(body, overrides);
  return request(app).post("/api/platform/login").send(body);
}

async function createOperatorToken(app, options = {}) {
  const operator = await createPlatformOperator(options);
  const login = await loginPlatform(app, operator);
  if (login.status !== 200) {
    throw new Error(`platform login failed: ${login.status} ${JSON.stringify(login.body)}`);
  }
  return { operator, token: login.body.access_token };
}

function provisionTenant(app, token, body) {
  return request(app).post("/api/tenants").set("Authorization", `Bearer ${token}`).send(body);
}

async function deletePlatformOperator(id) {
  if (!id) return;
  await adminPool.query("DELETE FROM platform_operators WHERE id = $1", [id]).catch(() => {});
}

module.exports = {
  DEFAULT_PASSWORD,
  createPlatformOperator,
  createOperatorToken,
  deletePlatformOperator,
  loginPlatform,
  mfaCode,
  provisionTenant,
};

"use strict";

/**
 * Create a platform operator account (cross-tenant support).
 *
 * Usage:
 *   OPERATOR_PHONE=05xxxxxxxx \
 *   OPERATOR_PASSWORD='strong-password-10+' \
 *   node scripts/create-platform-operator.js
 *
 * Optional:
 *   OPERATOR_NAME         display name (default: "Platform Operator")
 *   DATABASE_URL_MIGRATE  owner connection string
 *   DATABASE_URL          fallback when DATABASE_URL_MIGRATE is not set
 *
 * Idempotent for the phone number: an existing account is left unchanged.
 *
 * The account is created without MFA. On first login the operator gets a
 * short-lived setup token and must enroll TOTP at /api/platform/mfa/enroll
 * and /api/platform/mfa/verify before an access token is issued.
 */

const bcrypt = require("bcryptjs");
const { Pool } = require("pg");

function fail(msg) {
  console.error(`create-platform-operator: ${msg}`);
  process.exit(1);
}

for (const key of ["OPERATOR_PHONE", "OPERATOR_PASSWORD"]) {
  if (!process.env[key] || !String(process.env[key]).trim()) {
    fail(`missing required environment variable ${key}`);
  }
}

const phone = String(process.env.OPERATOR_PHONE).trim();
const password = String(process.env.OPERATOR_PASSWORD);
const name = String(process.env.OPERATOR_NAME || "Platform Operator").trim();

if (password.length < 8) {
  fail("OPERATOR_PASSWORD must be at least 8 characters");
}
if (!/^05\d{8}$/.test(phone)) {
  fail("OPERATOR_PHONE must be a Saudi mobile number like 05xxxxxxxx");
}

const databaseUrl =
  process.env.DATABASE_URL_MIGRATE ||
  process.env.DATABASE_URL ||
  "postgres://restaurant_user:local_dev_password@localhost:5432/restaurant";

const pool = new Pool({
  connectionString: databaseUrl,
  max: 1,
  connectionTimeoutMillis: 10_000,
});

async function main() {
  const existing = await pool.query("SELECT id FROM platform_operators WHERE phone = $1", [phone]);
  if (existing.rows.length > 0) {
    console.log(
      `create-platform-operator: account with phone ${phone} already exists (id=${existing.rows[0].id}); nothing to do.`
    );
    return;
  }
  const hash = await bcrypt.hash(password, 10);
  const inserted = await pool.query(
    `INSERT INTO platform_operators (name, phone, password_hash)
     VALUES ($1, $2, $3)
     RETURNING id`,
    [name, phone, hash]
  );
  console.log(
    `create-platform-operator: created account (id=${inserted.rows[0].id}, phone=${phone}).`
  );
}

main()
  .catch((err) => {
    console.error("create-platform-operator: failed:", err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end().catch(() => {});
  });

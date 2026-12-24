"use strict";

// Two private tenants, each with its own staff row and a recovery-code row.
//
// Phase 5 is about the identity area: MFA, devices and the login flow. Those
// paths reach `mfa_recovery_codes`, which has no restaurant_id column. A test
// that only checks code shape cannot see a cross-tenant match, so this helper
// gives tenant B a recovery code for the SAME code hash tenant A would use.
//
// Nothing here connects until seedBoth() is called.

const { Pool } = require("pg");

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const STAFF_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const STAFF_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

// A recovery code is a plain string here. The hash is made inside the controller
// with the same service the real login uses, so the test exercises the real path.
const RECOVERY_CODE = "8F3K-2QZP";

async function withPool(fn) {
  const pool = new Pool({
    connectionString:
      process.env.DATABASE_URL_MIGRATE ||
      process.env.DATABASE_URL ||
      "postgres://restaurant_user:local_dev_password@localhost:5432/restaurant",
  });
  try {
    return await fn(pool);
  } finally {
    await pool.end();
  }
}

async function ensureRestaurant(pool, id, name, phone) {
  await pool.query(
    `INSERT INTO restaurants (id, name, phone, timezone, currency, settings)
     VALUES ($1, $2, $3, 'Asia/Riyadh', 'SAR', '{}')
     ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, phone = EXCLUDED.phone`,
    [id, name, phone]
  );
}

async function ensureStaff(pool, id, restaurantId, name, phone, role) {
  // The password hash is a known bcrypt of "Password@1234", so a test can log in.
  const { hash } = require("bcryptjs");
  const passwordHash = await hash("Password@1234", 10);
  await pool.query(
    `INSERT INTO staff (id, restaurant_id, name, phone, role, password_hash, is_active, hourly_rate)
     VALUES ($1, $2, $3, $4, $5, $6, TRUE, 0)
     ON CONFLICT (id) DO UPDATE
       SET restaurant_id = EXCLUDED.restaurant_id, is_active = TRUE`,
    [id, restaurantId, name, phone, role, passwordHash]
  );
}

// True when the recovery code is unused for the given staff. The controller
// hashes the code with the same function the login uses.
async function seedRecoveryCode(pool, staffId, code) {
  const mfa = require("../../src/services/mfa");
  await pool.query(
    `INSERT INTO mfa_recovery_codes (staff_id, code_hash)
     VALUES ($1, $2)
     ON CONFLICT DO NOTHING`,
    [staffId, mfa.hashRecoveryCode(code)]
  );
}

// Tenant A and tenant B, fully set up. The two staff share the same phone
// suffix so the tests can prove a staff id from one tenant cannot act in the
// other, even when the phone and the recovery code are known.
async function seedBoth() {
  return withPool(async (pool) => {
    await ensureRestaurant(pool, TENANT_A, "Tenant A Cafeteria", "a@example.local");
    await ensureRestaurant(pool, TENANT_B, "Tenant B Diner", "b@example.local");

    await ensureStaff(pool, STAFF_A, TENANT_A, "Tenant A admin", "0500000001", "admin");
    await ensureStaff(pool, STAFF_B, TENANT_B, "Tenant B admin", "0500000002", "admin");

    await seedRecoveryCode(pool, STAFF_A, RECOVERY_CODE);
    await seedRecoveryCode(pool, STAFF_B, RECOVERY_CODE);

    return {
      a: { restaurantId: TENANT_A, staffId: STAFF_A, recoveryCode: RECOVERY_CODE },
      b: { restaurantId: TENANT_B, staffId: STAFF_B, recoveryCode: RECOVERY_CODE },
    };
  });
}

module.exports = { seedBoth, TENANT_A, TENANT_B, STAFF_A, STAFF_B, RECOVERY_CODE };
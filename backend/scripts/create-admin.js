"use strict";

/**
 * RMan — create the first admin account in a production database.
 *
 * Usage (Coolify container terminal, working dir = backend/):
 *   ADMIN_PHONE=05xxxxxxxx \
 *   ADMIN_PASSWORD='strong-password-10+' \
 *   RESTAURANT_NAME='Restaurant name' \
 *   node scripts/create-admin.js
 *
 * Optional:
 *   ADMIN_NAME            display name (default: "Admin")
 *   RESTAURANT_LEGAL_NAME legal name (default: RESTAURANT_NAME)
 *   DATABASE_URL_MIGRATE  owner connection string (required in production)
 *   DATABASE_URL          fallback when DATABASE_URL_MIGRATE is not set
 *
 * The script is idempotent for the phone number: if an account with that phone
 * already exists it does nothing and exits 0.
 */

const bcrypt = require("bcryptjs");
const { Pool } = require("pg");

const REQUIRED = ["ADMIN_PHONE", "ADMIN_PASSWORD", "RESTAURANT_NAME"];

function fail(msg) {
  console.error(`create-admin: ${msg}`);
  process.exit(1);
}

for (const key of REQUIRED) {
  if (!process.env[key] || !String(process.env[key]).trim()) {
    fail(`missing required environment variable ${key}`);
  }
}

const phone = String(process.env.ADMIN_PHONE).trim();
const password = String(process.env.ADMIN_PASSWORD);
const restaurantName = String(process.env.RESTAURANT_NAME).trim();
const adminName = String(process.env.ADMIN_NAME || "Admin").trim();
const legalName = String(process.env.RESTAURANT_LEGAL_NAME || restaurantName).trim();

if (password.length < 8) {
  fail("ADMIN_PASSWORD must be at least 8 characters");
}
if (!/^05\d{8}$/.test(phone)) {
  fail("ADMIN_PHONE must be a Saudi mobile number like 05xxxxxxxx");
}

const databaseUrl =
  process.env.DATABASE_URL_MIGRATE ||
  process.env.DATABASE_URL ||
  "postgres://restaurant_user:local_dev_password@localhost:5432/restaurant";

if (process.env.NODE_ENV === "production" && !process.env.DATABASE_URL_MIGRATE && !process.env.DATABASE_URL) {
  fail("DATABASE_URL_MIGRATE (or DATABASE_URL) is required in production");
}

const pool = new Pool({
  connectionString: databaseUrl,
  max: 1,
  connectionTimeoutMillis: 10_000,
});

async function main() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Reuse an existing restaurant when present so we never create duplicates on
    // re-runs; otherwise create the first tenant.
    let restaurantId;
    const existingRestaurant = await client.query(
      "SELECT id, name FROM restaurants ORDER BY created_at ASC LIMIT 1"
    );
    if (existingRestaurant.rows.length > 0) {
      restaurantId = existingRestaurant.rows[0].id;
      console.log(`create-admin: using existing restaurant "${existingRestaurant.rows[0].name}" (${restaurantId})`);
    } else {
      const inserted = await client.query(
        `INSERT INTO restaurants (name, legal_name, is_active)
         VALUES ($1, $2, TRUE)
         RETURNING id`,
        [restaurantName, legalName]
      );
      restaurantId = inserted.rows[0].id;
      console.log(`create-admin: created restaurant "${restaurantName}" (${restaurantId})`);
    }

    // Idempotent on phone within this restaurant: do not overwrite an existing account.
    const existingStaff = await client.query(
      "SELECT id, role FROM staff WHERE restaurant_id = $1 AND phone = $2",
      [restaurantId, phone]
    );
    if (existingStaff.rows.length > 0) {
      await client.query("ROLLBACK");
      console.log(
        `create-admin: account with phone ${phone} already exists (id=${existingStaff.rows[0].id}, role=${existingStaff.rows[0].role}); nothing to do.`
      );
      return;
    }

    const hash = await bcrypt.hash(password, 10);
    const staff = await client.query(
      `INSERT INTO staff (restaurant_id, name, phone, role, password_hash, is_active)
       VALUES ($1, $2, $3, 'admin', $4, TRUE)
       RETURNING id`,
      [restaurantId, adminName, phone, hash]
    );

    await client.query("COMMIT");
    console.log(`create-admin: created admin account (id=${staff.rows[0].id}, phone=${phone})`);
    console.log("create-admin: done. You can now sign in with the provided phone and password.");
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch (_) {
      // ignore
    }
    console.error("create-admin: failed:", err.message);
    process.exitCode = 1;
  } finally {
    client.release();
  }
}

main()
  .catch((err) => {
    console.error("create-admin: unexpected error:", err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end().catch(() => {});
  });

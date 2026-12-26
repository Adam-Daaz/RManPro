"use strict";

module.exports = async () => {
  // This truncates every order-side table in whatever DATABASE_URL points at.
  // One mistyped shell variable must not be able to wipe a real database.
  if (process.env.NODE_ENV !== "test") {
    throw new Error(
      `refusing to truncate: NODE_ENV must be "test" (got ${JSON.stringify(process.env.NODE_ENV)})`
    );
  }

  const { Pool } = require("pg");
  const pool = new Pool({
    connectionString:
      process.env.DATABASE_URL_MIGRATE ||
      process.env.DATABASE_URL ||
      "postgres://restaurant_user:local_dev_password@localhost:5432/restaurant",
  });
  const tables = [
    "order_status_log",
    "order_items",
    "order_discounts",
    "order_splits",
    "payments",
    "refunds",
    "orders",
    "print_jobs",
    "discounts",
    "customers",
    "tenant_rate_buckets",
  ];
  try {
    await pool.query(`TRUNCATE TABLE ${tables.join(", ")} RESTART IDENTITY CASCADE`);
    await pool.query("UPDATE menu_items SET is_available = TRUE");
  } finally {
    await pool.end();
  }
};
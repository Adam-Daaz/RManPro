"use strict";

module.exports = async () => {
  const { Pool } = require("pg");
  const pool = new Pool({
    connectionString:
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
  ];
  try {
    await pool.query(`TRUNCATE TABLE ${tables.join(", ")} RESTART IDENTITY CASCADE`);
    await pool.query("UPDATE menu_items SET is_available = TRUE");
  } finally {
    await pool.end();
  }
};
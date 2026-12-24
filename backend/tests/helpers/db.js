"use strict";

/**
 * Test fixture pool. Uses DATABASE_URL (the migration/owner role) so fixture
 * code can run DDL that the API role rman_app must not have. The app under
 * test always uses src/db/pool.js (rman_app).
 */
const { Pool } = require("pg");

const adminPool = new Pool({
  connectionString:
    process.env.DATABASE_URL_MIGRATE ||
    process.env.DATABASE_URL ||
    "postgres://restaurant_user:local_dev_password@localhost:5432/restaurant",
  max: 2,
  application_name: "rman-tests-admin",
});

module.exports = { adminPool };

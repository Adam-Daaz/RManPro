"use strict";

// Tests keep their fixture queries on adminPool (tests/helpers/db.js). The
// app under test uses src/db/pool.js (rman_app); close that pool once each test
// file finishes so Jest does not wait on idle connections.
const { pool } = require("../src/db/pool");
const { systemPool } = require("../src/db/system-pool");

afterAll(async () => {
  await pool.end().catch(() => {});
  await systemPool.end().catch(() => {});
});

"use strict";

if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = "postgres://restaurant_user:local_dev_password@localhost:5432/restaurant";
}
if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = "rman-dev-jwt-secret-change-in-production";
}
process.env.LOG_LEVEL = process.env.LOG_LEVEL || "silent";
// Keep test output readable; WS server is intentionally absent in tests.
console.warn = () => {};
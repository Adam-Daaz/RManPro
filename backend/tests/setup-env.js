"use strict";

// global-setup.js truncates tables and refuses to run outside a test
// environment; make sure `npm test` always declares it.
process.env.NODE_ENV = process.env.NODE_ENV || "test";

if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = "postgres://restaurant_user:local_dev_password@localhost:5432/restaurant";
}
if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = "rman-dev-jwt-secret-change-in-production";
}
process.env.LOG_LEVEL = process.env.LOG_LEVEL || "silent";

// The authorization matrix calls every route with every role in one run, which
// is far above the production burst ceilings. The limiters read these on boot.
process.env.API_RATE_LIMIT_MAX = process.env.API_RATE_LIMIT_MAX || "100000";
process.env.LOGIN_RATE_LIMIT_MAX = process.env.LOGIN_RATE_LIMIT_MAX || "10000";

// Fixed ceilings so the refund/discount cap assertions do not move with
// product defaults.
process.env.REFUND_CASHIER_LIMIT = process.env.REFUND_CASHIER_LIMIT || "200";
process.env.CASH_PAYOUT_CASHIER_LIMIT = process.env.CASH_PAYOUT_CASHIER_LIMIT || "200";
process.env.DISCOUNT_CASHIER_LIMIT = process.env.DISCOUNT_CASHIER_LIMIT || "100";

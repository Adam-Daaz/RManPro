"use strict";

// global-setup.js truncates tables and refuses to run outside a test
// environment; make sure `npm test` always declares it.
process.env.NODE_ENV = process.env.NODE_ENV || "test";

// Reports cut days in the Riyadh day (REPORT_TIME_ZONE). Pin both the Node
// process and every database session to Asia/Riyadh so no test depends on the
// machine timezone or on the UTC day boundary.
process.env.TZ = "Asia/Riyadh";

function withRiyadhTimezone(url) {
  if (!url || /[?&]options=/.test(url)) return url;
  return url + (url.includes("?") ? "&" : "?") + "options=" + encodeURIComponent("-c timezone=Asia/Riyadh");
}
for (const key of ["TEST_DATABASE_URL", "DATABASE_URL", "DATABASE_URL_MIGRATE", "DATABASE_URL_SYSTEM"]) {
  if (process.env[key]) process.env[key] = withRiyadhTimezone(process.env[key]);
}

// Tests truncate orders and write menu rows. Point them at a throwaway database
// so a local demo keeps its data.
if (process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = withRiyadhTimezone(
    "postgres://restaurant_user:local_dev_password@localhost:5432/restaurant"
  );
}
// Fixtures, seeds and global truncation use the owner role. The app under test
// derives its rman_app / rman_system URLs from DATABASE_URL and the passwords.
process.env.DATABASE_URL_MIGRATE = process.env.DATABASE_URL_MIGRATE || process.env.DATABASE_URL;
if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = "rman-dev-jwt-secret-change-in-production";
}
process.env.LOG_LEVEL = process.env.LOG_LEVEL || "silent";

// A shared database is still possible by accident; say it once, loudly.
if (!process.env.TEST_DATABASE_URL && process.env.NODE_ENV === "test") {
  const name = (process.env.DATABASE_URL.split("/").pop() || "").split("?")[0];
  if (!name.endsWith("_test") && process.env.ALLOW_SHARED_TEST_DB !== "1") {
    console.warn(
      `warning: tests are using the shared database "${name}". ` +
        "Set TEST_DATABASE_URL to a dedicated database to keep demo data."
    );
  }
}

// The authorization matrix calls every route with every role in one run, which
// is far above the production burst ceilings. The limiters read these on boot.
process.env.API_RATE_LIMIT_MAX = process.env.API_RATE_LIMIT_MAX || "100000";
process.env.LOGIN_RATE_LIMIT_MAX = process.env.LOGIN_RATE_LIMIT_MAX || "10000";
// Signup and resend limits: the suite signs up from one host many times.
process.env.SIGNUP_IP_RATE_LIMIT_MAX = process.env.SIGNUP_IP_RATE_LIMIT_MAX || "100000";
process.env.SIGNUP_PHONE_RATE_LIMIT_MAX = process.env.SIGNUP_PHONE_RATE_LIMIT_MAX || "100000";
process.env.RESEND_IP_RATE_LIMIT_MAX = process.env.RESEND_IP_RATE_LIMIT_MAX || "100000";
process.env.RESEND_PHONE_RATE_LIMIT_MAX = process.env.RESEND_PHONE_RATE_LIMIT_MAX || "100000";
// Verification mail retry: no real wait between attempts in tests.
process.env.VERIFY_EMAIL_RETRY_DELAY_MS = process.env.VERIFY_EMAIL_RETRY_DELAY_MS || "1";
// The durable per-tenant limiter counts every request in the database, and the
// whole suite speaks as the same seeded tenant. Raise it so one suite's turns
// do not spend another suite's budget.
process.env.TENANT_RATE_LIMIT_MAX = process.env.TENANT_RATE_LIMIT_MAX || "100000";

// Fixed ceilings so the refund/discount cap assertions do not move with
// product defaults.
process.env.REFUND_CASHIER_LIMIT = process.env.REFUND_CASHIER_LIMIT || "200";
process.env.CASH_PAYOUT_CASHIER_LIMIT = process.env.CASH_PAYOUT_CASHIER_LIMIT || "200";
process.env.DISCOUNT_CASHIER_LIMIT = process.env.DISCOUNT_CASHIER_LIMIT || "100";

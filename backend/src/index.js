"use strict";

/**
 * نقطة الدخول (§13): تتحقق من الإعداد، ترفع HTTP server، وتغلق بأمان.
 * لا تموت إن كانت القاعدة متوقفة مؤقتًا — /health يعلن 503 وCoolify يعيد التشغيل.
 */
const http = require("node:http");

// A known fallback secret in production would let anyone forge an admin token.
// Fail closed instead of silently signing with the development value.
if (process.env.NODE_ENV === "production" && !process.env.JWT_SECRET) {
  console.error("FATAL: JWT_SECRET is required when NODE_ENV=production");
  process.exit(1);
}

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";

 // Use default DATABASE_URL if not set (for Coolify/Docker Compose deployments)
 if (!process.env.DATABASE_URL) {
   process.env.DATABASE_URL = "postgres://restaurant_user:local_dev_password@postgres:5432/restaurant";
 }
 // Note: In production Coolify, set DATABASE_URL in Application → Environment Variables for proper connectivity

const app = require("./app");
const { checkDatabase, closePool } = require("./db/pool");
const wsServer = require("./ws/server");

const server = http.createServer(app);
wsServer.attach(server);

server.listen(PORT, HOST, () => {
  console.log(`RMan API listening on http://${HOST}:${PORT}`);

  checkDatabase()
    .then(({ latencyMs }) => console.log(`database reachable (${latencyMs}ms)`))
    .catch((err) => console.error(`database unreachable at startup: ${err.message}`));

  // Announce print jobs that exhausted their retries (migration 29).
  // Disable with PRINT_ALERT_WORKER=false.
  if (process.env.PRINT_ALERT_WORKER !== "false") {
    const { notifyFailedPrintJobs } = require("./lib/print-alerts");
    const alerts = setInterval(() => {
      notifyFailedPrintJobs().catch((err) =>
        console.error(`print alert worker: ${err.message}`)
      );
    }, Number(process.env.PRINT_ALERT_INTERVAL_MS) || 15000);
    alerts.unref();
  }

  // Scheduled report email worker (M13). Disable with EMAIL_SCHEDULE_WORKER=false.
  if (process.env.EMAIL_SCHEDULE_WORKER !== "false") {
    const { processDueSchedules } = require("./controllers/email-schedules");
    const interval = setInterval(() => {
      processDueSchedules().catch((err) => console.error(`email schedule worker: ${err.message}`));
    }, Number(process.env.EMAIL_SCHEDULE_INTERVAL_MS) || 60000);
    interval.unref();
  }

  // Background ZATCA retry worker (item 2). Disable with ZATCA_RETRY_WORKER=false.
  if (process.env.ZATCA_RETRY_WORKER !== "false") {
    const { processDueSubmissions } = require("./controllers/invoices");
    const interval = setInterval(() => {
      processDueSubmissions().catch((err) => console.error(`zatca retry worker: ${err.message}`));
    }, Number(process.env.ZATCA_RETRY_INTERVAL_MS) || 60000);
    interval.unref();
  }
});

let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received — shutting down`);

  // سقف زمني حتى لا يتعلّق النشر على اتصال مفتوح.
  const forceExit = setTimeout(() => process.exit(1), 10_000);
  forceExit.unref();

  server.close(() => {
    closePool()
      .catch((err) => console.error(`closing pool: ${err.message}`))
      .finally(() => process.exit(0));
  });
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

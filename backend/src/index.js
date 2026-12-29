"use strict";

/**
 * نقطة الدخول (§13): تتحقق من الإعداد، ترفع HTTP server، وتغلق بأمان.
 * لا تموت إن كانت القاعدة متوقفة مؤقتًا — /health يعلن 503 وCoolify يعيد التشغيل.
 */
const http = require("node:http");

// One config module validates the environment. It refuses to boot in
// production without DATABASE_URL or JWT_SECRET instead of falling back to the
// development database or the well-known development signing key.
let config;
try {
  config = require("./config");
} catch (err) {
  console.error(`FATAL: ${err.message}`);
  process.exit(1);
}

const PORT = config.port;
const HOST = config.host;

const { platformSmtpConfig } = require("./services/email");
if (!platformSmtpConfig()) {
  console.warn(
    "platform SMTP is not configured: signup verification mail is skipped and admins are unlocked without a verified email"
  );
}

const app = require("./app");
const { checkDatabase, closePool } = require("./db/pool");
const wsServer = require("./ws/server");
const { fanout } = require("./ws/fanout");

const server = http.createServer(app);
wsServer.attach(server);
// Cross-instance WebSocket fanout (PostgreSQL LISTEN/NOTIFY). Off by default.
if (process.env.WS_FANOUT === "pg") {
  fanout.start().catch((err) => console.error(`ws fanout start: ${err.message}`));
}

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

  // Overdue kitchen orders and the daily summary email. Both are best-effort.
  // Disable with OPS_MAIL_WORKER=false.
  if (process.env.OPS_MAIL_WORKER !== "false") {
    const { notifyOverdueOrders, sendDailySummaries } = require("./services/ops-mail");
    const overdue = setInterval(() => {
      notifyOverdueOrders().catch((err) => console.error(`overdue mail worker: ${err.message}`));
    }, Number(process.env.OVERDUE_MAIL_INTERVAL_MS) || 60000);
    overdue.unref();
    const summary = setInterval(() => {
      sendDailySummaries().catch((err) => console.error(`daily summary worker: ${err.message}`));
    }, Number(process.env.DAILY_SUMMARY_INTERVAL_MS) || 300000);
    summary.unref();
  }

  // Flush per-tenant request metrics into tenant_metrics_windows.
  // Disable with METRICS_FLUSH_WORKER=false.
  if (process.env.METRICS_FLUSH_WORKER !== "false") {
    const { flushMetrics } = require("./services/metrics-flusher");
    const interval = setInterval(() => {
      flushMetrics().catch((err) => console.error(`metrics flush: ${err.message}`));
    }, Number(process.env.METRICS_FLUSH_INTERVAL_MS) || 10000);
    interval.unref();
  }

  // Keep error_log bounded: drop handled errors after the retention window and
  // cap the rows per restaurant. Disable with ERROR_LOG_PRUNE_WORKER=false.
  if (process.env.ERROR_LOG_PRUNE_WORKER !== "false") {
    const errorLog = require("./lib/error-log");
    const run = () =>
      errorLog
        .prune({
          days: Number(process.env.ERROR_LOG_RETENTION_DAYS) || undefined,
          maxPerRestaurant: Number(process.env.ERROR_LOG_MAX_ROWS) || undefined,
        })
        .catch((err) => console.error(`error log prune: ${err.message}`));
    run();
    const interval = setInterval(run, Number(process.env.ERROR_LOG_PRUNE_INTERVAL_MS) || 6 * 60 * 60 * 1000);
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

  // Manager alert sweep (Atlas 7): late tickets, open table calls, cash short at
  // a shift close, low stock and margin alerts. Disable with MANAGER_ALERT_WORKER=false.
  if (process.env.MANAGER_ALERT_WORKER !== "false") {
    const { runAlertSweep } = require("./services/manager-alerts");
    const run = () =>
      runAlertSweep().catch((err) => console.error(`manager alerts: ${err.message}`));
    run();
    const interval = setInterval(run, Number(process.env.MANAGER_ALERT_INTERVAL_MS) || 300000);
    interval.unref();
  }

  // Seated-or-no-show sweep (Atlas 6). A booking that passed its grace time
  // without a seat becomes no_show. Disable with RESERVATION_WORKER=false.
  if (process.env.RESERVATION_WORKER !== "false") {
    const { markNoShows, sendReservationReminders } = require("./controllers/reservations");
    const run = () => {
      markNoShows().catch((err) => console.error(`reservation no-show sweep: ${err.message}`));
      if (typeof sendReservationReminders === "function") {
        sendReservationReminders().catch((err) => console.error(`reservation reminders: ${err.message}`));
      }
    };
    run();
    const interval = setInterval(run, Number(process.env.RESERVATION_SWEEP_INTERVAL_MS) || 300000);
    interval.unref();
  }

  // Aggregator status outbox (Atlas 10). Pending pushes go to the partner
  // webhook. Disable with AGGREGATOR_WORKER=false.
  if (process.env.AGGREGATOR_WORKER !== "false") {
    const { pushPending } = require("./controllers/aggregators");
    const run = () =>
      pushPending().catch((err) => console.error(`aggregator push: ${err.message}`));
    const interval = setInterval(run, Number(process.env.AGGREGATOR_PUSH_INTERVAL_MS) || 60000);
    interval.unref();
  }

  // Automatic expiry waste (FIFO lots). Disable with EXPIRY_WASTE_WORKER=false.
  if (process.env.EXPIRY_WASTE_WORKER !== "false") {
    const { runExpirySweep } = require("./controllers/inventory");
    const run = () => runExpirySweep().catch((err) => console.error(`expiry waste worker: ${err.message}`));
    run();
    const interval = setInterval(run, Number(process.env.EXPIRY_WASTE_INTERVAL_MS) || 300000);
    interval.unref();
  }
});

let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received — shutting down`);
  fanout.stop();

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

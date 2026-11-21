"use strict";

/**
 * نقطة الدخول (§13): تتحقق من الإعداد، ترفع HTTP server، وتغلق بأمان.
 * لا تموت إن كانت القاعدة متوقفة مؤقتًا — /health يعلن 503 وCoolify يعيد التشغيل.
 */
const http = require("node:http");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";

if (!process.env.DATABASE_URL) {
  console.error("FATAL: DATABASE_URL is not set (§7C — الخطوة 5)");
  process.exit(1);
}

const app = require("./app");
const { checkDatabase, closePool } = require("./db/pool");

const server = http.createServer(app);

server.listen(PORT, HOST, () => {
  console.log(`RMan API listening on http://${HOST}:${PORT}`);

  checkDatabase()
    .then(({ latencyMs }) => console.log(`database reachable (${latencyMs}ms)`))
    .catch((err) => console.error(`database unreachable at startup: ${err.message}`));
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

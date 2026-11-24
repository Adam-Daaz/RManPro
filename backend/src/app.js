"use strict";

/**
 * Express app (§13): helmet + compression + pino-http + express.static.
 * ترتيب التسجيل مهم: /health و /api قبل express.static وإلا التقطتهما ملفات ثابتة (§5).
 */
const path = require("node:path");
const express = require("express");
const helmet = require("helmet");
const compression = require("compression");
const rateLimit = require("express-rate-limit");
const pinoHttp = require("pino-http");
const pino = require("pino");

const { checkDatabase } = require("./db/pool");
const docsRouter = require("./docs/swagger");

const isProduction = process.env.NODE_ENV === "production";
const frontendDir = path.join(__dirname, "..", "..", "frontend");

const logger = pino({
  level: process.env.LOG_LEVEL || (isProduction ? "info" : "debug"),
  redact: ["req.headers.authorization", "req.headers.cookie"],
});

const app = express();

// Traefik (Coolify) هو الوكيل الأمامي: لازمه ليعرف IP العميل الحقيقي في rate limiting.
app.set("trust proxy", 1);
app.disable("x-powered-by");

app.use(
  helmet({
    // Swagger UI يعتمد <style> مضمّنة؛ الباقي يبقى على 'self' لأن الواجهات من نفس الأصل.
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:"],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'self'"],
      },
    },
  })
);
app.use(compression());
app.use(
  pinoHttp({
    logger,
    autoLogging: {
      // Health Check كل 30 ثانية — لا نملأ اللوجات به (§7C-13).
      ignore: (req) => req.url === "/health",
    },
  })
);
app.use(express.json({ limit: "1mb" }));

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: { code: "rate_limited", message: "too many requests" } },
});

// ── Health (بلا مصادقة، قبل أي ملف ثابت) ─────────────────────────────────────
app.get("/health", async (req, res) => {
  const base = {
    uptime_s: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  };

  try {
    const { latencyMs } = await checkDatabase();
    res.status(200).json({
      status: "ok",
      ...base,
      db: { status: "up", latency_ms: latencyMs },
    });
  } catch (err) {
    req.log.warn({ err }, "health check failed: database unreachable");
    res.status(503).json({
      status: "error",
      ...base,
      db: { status: "down" },
    });
  }
});

// ── API ─────────────────────────────────────────────────────────────────────
const { authenticateToken } = require("./middleware/auth");

// محاولات الدخول: سقف أشد من السقف العام (PIN من 6 أرقام يحتاج حماية من التخمين).
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: { code: "rate_limited", message: "too many login attempts" } },
});

// agent الطباعة المحلي: توكن جهاز (لا JWT) — يجب أن يسبق authenticateToken
const printRoutes = require("./routes/print");
app.use("/printing/agent", rateLimit({ windowMs: 60 * 1000, limit: 120, standardHeaders: "draft-8", legacyHeaders: false }), printRoutes.agentRouter);

app.use("/api/docs", docsRouter);
app.use("/api", apiLimiter);
app.use("/api/auth/login", loginLimiter);
app.use("/api/auth", require("./routes/auth")); // login/refresh علنيان؛ logout يحمي نفسه

// كل ما بعد هذا السطر يتطلب Bearer token.
app.use("/api", authenticateToken);

const payments = require("./routes/payments");
const discounts = require("./routes/discounts");
const modifiers = require("./routes/modifiers");

app.use("/api/dashboard", require("./routes/dashboard"));
app.use("/api/orders", require("./routes/orders"));
app.use("/api/orders", payments); //   /:id/payments  /:id/refund
app.use("/api/orders", require("./routes/splits")); //  /:id/splits...
app.use("/api/orders", discounts.orderRouter); //   /:id/discounts...
app.use("/api", payments.refundsRouter); //  /refunds  /refunds/:id/approve
app.use("/api/discounts", discounts);
app.use("/api/menu/modifier-groups", modifiers);
app.use("/api/menu", modifiers.menuRouter);
app.use("/api/menu", require("./routes/menu"));
app.use("/api/inventory", require("./routes/inventory"));
app.use("/api/shifts", require("./routes/shifts"));
app.use("/api/tables", require("./routes/tables"));
app.use("/api/staff", require("./routes/staff"));
app.use("/api/print", printRoutes);

// 404 لأي مسار API غير معروف — يأتي بعد كل المسارات.
app.use("/api", (req, res) => {
  res.status(404).json({
    error: { code: "not_found", message: `no route for ${req.method} ${req.originalUrl}` },
  });
});

app.get("/", (req, res) => res.redirect("/login.html"));

// ── الواجهات الثابتة على نفس الأصل (بلا CORS — §3) ─────────────────────────
app.use(
  express.static(frontendDir, {
    extensions: ["html"],
    maxAge: isProduction ? "1h" : 0,
  })
);

app.use((req, res) => {
  res.status(404).type("text/plain").send("Not found");
});

// Express 5 يمرّر أخطاء async هنا تلقائيًا.
// أخطاء PostgreSQL الشائعة تُترجم لرموز HTTP مناسبة بدل 500.
const PG_ERRORS = {
  "22P02": [400, "validation_error", "invalid id or value format"],
  "23505": [409, "conflict", "duplicate value"],
  "23503": [400, "validation_error", "referenced record does not exist or is in use"],
  "23514": [400, "validation_error", "value violates a data rule"],
};

app.use((err, req, res, _next) => {
  const pg = PG_ERRORS[err.code];
  const status = pg ? pg[0] : Number(err.status || err.statusCode) || 500;
  const code = pg ? pg[1] : err.errorCode || (status === 500 ? "internal_error" : "request_error");
  const message = pg ? pg[2] : status === 500 ? "internal server error" : err.message;

  if (status >= 500) req.log.error({ err }, "unhandled request error");
  else req.log.warn({ err: { message: err.message, code: err.code } }, "request rejected");

  res.status(status).json({ error: { code, message } });
});

module.exports = app;

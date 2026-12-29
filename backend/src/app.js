"use strict";

/**
 * Express app (§13): helmet + compression + pino-http + express.static.
 * ترتيب التسجيل مهم: /health و /api قبل express.static وإلا التقطتهما ملفات ثابتة (§5).
 */
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const helmet = require("helmet");
const compression = require("compression");
const rateLimit = require("express-rate-limit");
const pinoHttp = require("pino-http");
const pino = require("pino");
const jwt = require("jsonwebtoken");

const config = require("./config");
const { checkDatabase } = require("./db/pool");
const { platformSmtpConfig } = require("./services/email");
const docsRouter = require("./docs/swagger");

// Route modules
const auditRouter = require("./routes/audit");
const aggregatorsRouter = require("./routes/aggregators");
const budgetsRouter = require("./routes/budgets");
const authRouter = require("./routes/auth");
const branchesRouter = require("./routes/branches");
const customersRouter = require("./routes/customers");
const deliveryRouter = require("./routes/delivery");
const demoRouter = require("./routes/demo");
const dashboardRouter = require("./routes/dashboard");
const discountsRouter = require("./routes/discounts");
const cancelReasonsRouter = require("./routes/cancel-reasons");
const checklistsRouter = require("./routes/checklists");
const emailSchedulesRouter = require("./routes/email-schedules");
const featureFlagsRouter = require("./routes/feature-flags");
const inventoryRouter = require("./routes/inventory");
const recipesRouter = require("./routes/recipes");
const invoicesRouter = require("./routes/invoices");
const integrationsRouter = require("./routes/integrations");
const menuRouter = require("./routes/menu");
const monitoringRouter = require("./routes/monitoring");
const modifiersRouter = require("./routes/modifiers");
const ordersRouter = require("./routes/orders");
const paymentsRouter = require("./routes/payments");
const printRouter = require("./routes/print");
const productionUnitsRouter = require("./routes/production-units");
const reportsRouter = require("./routes/reports");
const reservationsRouter = require("./routes/reservations");
const settingsRouter = require("./routes/settings");
const shiftsRouter = require("./routes/shifts");
const syncRouter = require("./routes/sync");
const staffRouter = require("./routes/staff");
const splitsRouter = require("./routes/splits");
const tablesRouter = require("./routes/tables");
const tenantsRouter = require("./routes/tenants");
const platformRouter = require("./routes/platform");
const internalRouter = require("./routes/internal");
const tenantMetrics = require("./middleware/tenant-metrics");

const isProduction = process.env.NODE_ENV === "production";
const frontendDir = path.join(__dirname, "..", "..", "frontend");

const { getTenantId } = require("./lib/tenant-log-context");

const logger = pino({
  level: process.env.LOG_LEVEL || (isProduction ? "info" : "debug"),
  mixin: () => ({ tenant_id: getTenantId() }),
  redact: [
    "req.headers.authorization",
    "req.headers.cookie",
    "req.body.password",
    "req.body.phone",
    "req.body.customer_phone",
    "req.body.email",
  ],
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
        // كل السكربتات في frontend/ ملفات خارجية على نفس الأصل، فلا حاجة لـ 'unsafe-inline'.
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
app.use(tenantMetrics);

// Env override exists so the authorization matrix can hit every route with every
// role in one run. Garbage in the env must not disable the limiter.
const apiLimit = Number(process.env.API_RATE_LIMIT_MAX);

// A signed admin token skips the shared API burst ceiling. The role is read
// from a verified token, not a header the caller can write. The login limiter
// still protects sign-in.
function isSignedInAdmin(req) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) return false;
  try {
    const payload = jwt.verify(header.slice(7), config.jwtSecret);
    return Boolean(payload && payload.role === "admin");
  } catch (err) {
    return false;
  }
}

const tenantRateLimit = require("./middleware/tenant-rate-limit");

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number.isFinite(apiLimit) && apiLimit > 0 ? apiLimit : 300,
  skip: isSignedInAdmin,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: { code: "rate_limited", message: "too many requests" } },
});

// ── Health (بلا مصادقة، قبل أي ملف ثابت) ─────────────────────────────────────
app.get("/health", async (req, res) => {
  const base = {
    version: config.version,
    uptime_s: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
    // Shows whether signup verification mail can leave this instance.
    smtp: { verification_ready: Boolean(platformSmtpConfig()) },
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

// ── API docs ─────────────────────────────────────────────────────────────────
app.use("/api/docs", docsRouter);

// ── App version (public, before the limiter) ─────────────────────────────────
app.get("/api/version", (req, res) => {
  res.json({ version: config.version });
});

// ── API rate limit (applies to all /api/* routes) ─────────────────────────────
app.use("/api", apiLimiter);
app.use("/api", tenantRateLimit);

// ── API routes (mounted BEFORE catch-all) ────────────────────────────────────
app.use("/api/audit", auditRouter);
app.use("/api/aggregators", aggregatorsRouter);
app.use("/api/branches", branchesRouter);
app.use("/api/budgets", budgetsRouter);
app.use("/api/auth", authRouter);
app.use("/api/customers", customersRouter);
app.use("/api/delivery", deliveryRouter);
app.use("/api/feature-flags", featureFlagsRouter);
app.use("/api/demo", demoRouter);
app.use("/api/dashboard", dashboardRouter);
app.use("/api", discountsRouter);
app.use("/api/settings/email-schedules", emailSchedulesRouter);
app.use("/api/inventory", inventoryRouter);
app.use("/api/integrations", integrationsRouter);
app.use("/api/cancel-reasons", cancelReasonsRouter);
app.use("/api/checklists", checklistsRouter);
app.use("/api/recipes", recipesRouter);
app.use("/api/invoices", invoicesRouter);
app.use("/api/menu", menuRouter);
app.use("/api/menu", modifiersRouter);
app.use("/api/monitoring", monitoringRouter);
app.use("/api/orders", ordersRouter);
app.use("/api", paymentsRouter);
app.use("/api/orders", splitsRouter);
app.use("/api/print", printRouter);
app.use("/api/production-units", productionUnitsRouter);
app.use("/api/reports", reportsRouter);
app.use("/api/reservations", reservationsRouter);
app.use("/api/service-requests", reservationsRouter.serviceRouter);
app.use("/api/settings", settingsRouter);
app.use("/api/shifts", shiftsRouter);
app.use("/api/sync", syncRouter);
app.use("/api/staff", staffRouter);
app.use("/api/tables", tablesRouter);
app.use("/api/tenants", tenantsRouter);
app.use("/api/platform", platformRouter);
app.use("/api/internal", internalRouter);

// ── API catch-all (returns 404 for unmatched /api/* paths) ───────────────────
app.use("/api", (req, res) => {
  res.status(404).json({
    error: { code: "not_found", message: `no route for ${req.method} ${req.originalUrl}` },
  });
});

// ── الواجهات الثابتة على نفس الأصل (بلا CORS — §3) ─────────────────────────
// HTML files carry __ASSET_VERSION__ in their CSS/JS links. Fill it from
// backend/package.json when the page is sent, so a version bump needs no HTML
// edits and a deploy never points at old asset URLs.
const ASSET_VERSION_TOKEN = "__ASSET_VERSION__";

function sendHtmlWithVersion(req, res, next) {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  let urlPath = req.path || "/";
  try {
    urlPath = decodeURIComponent(urlPath);
  } catch (err) {
    return next();
  }
  if (urlPath.includes("\0")) return next();
  let rel = urlPath === "/" ? "/login.html" : urlPath;
  if (!path.extname(rel)) rel += ".html";
  if (!rel.endsWith(".html")) return next();
  const filePath = path.join(frontendDir, rel);
  if (!filePath.startsWith(frontendDir + path.sep)) return next();
  fs.readFile(filePath, "utf8", (err, html) => {
    if (err) return next();
    if (!html.includes(ASSET_VERSION_TOKEN)) return next();
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.send(html.split(ASSET_VERSION_TOKEN).join(config.version));
  });
}

app.use(sendHtmlWithVersion);
app.use(
  express.static(frontendDir, {
    index: "login.html",
    extensions: ["html"],
    maxAge: isProduction ? "1h" : 0,
    // HTML and JS decide how a page looks, so a deploy must show them at once:
    // let the browser revalidate these files instead of keeping the 1h cache.
    // CSS and images keep it.
    setHeaders: (res, filePath) => {
      if (/\.(html|js|css)$/.test(filePath)) res.setHeader("Cache-Control", "no-cache");
    },
  })
);

app.use((req, res) => {
  res.status(404).type("text/plain").send("Not found");
});

const { handleError } = require("./lib/http-error");

// Express 5 يمرّر أخطاء async هنا تلقائيًا. Controllers answer through the same
// helper, so a thrown error and a caught one produce one shape (and one record).
app.use((err, req, res, _next) => handleError(res, err, req));

module.exports = app;

"use strict";

/**
 * systemPool — connection pool for the few legitimate cross-tenant paths.
 *
 * It logs in as `rman_system` (NOSUPERUSER, BYPASSRLS; migration 93). Use it
 * only where the tenant is not known yet or the job is deliberately global,
 * and always with an explicit tenant predicate on the rows you read or write.
 *
 * Allowlist (12 paths max; gate S1 — enforced by scripts/system-pool-audit.js):
 *   1. health check                        db/pool.js
 *   2. authentication & platform operations controllers/auth.js,
 *      services/auth-session.js, middleware/platform-auth.js,
 *      controllers/platform.js, controllers/tenants.js
 *   3. public tenant lookup                controllers/menu.js, controllers/orders.js,
 *      services/tenant-status.js, services/feature-flags.js
 *   4. failed-print sweep                  lib/print-alerts.js
 *   5. observability retention/metrics read lib/error-log.js
 *   6. no-show sweep                       controllers/reservations.js
 *   7. ZATCA retry sweep                   controllers/invoices.js
 *   8. email schedule sweep                controllers/email-schedules.js
 *   9. ops mail sweeps                     services/ops-mail.js
 *  10. manager alert sweep                 services/manager-alerts.js
 *  11. aggregator webhook & push           controllers/aggregators.js,
 *      services/integrations.js
 *  12. expiry waste sweep                  controllers/inventory.js
 *
 * Infrastructure (not a tenant path): ws/fanout.js opens one dedicated
 * pg Client for LISTEN/NOTIFY on rman_ws_fanout; it runs no tenant queries.
 *
 * Every per-tenant follow-up uses the normal pool inside
 * runWithTenant(tenantId, ...).
 */
const { Pool } = require("pg");

const config = require("../config");

const systemPool = new Pool({
  connectionString: config.systemDatabaseUrl,
  max: 4,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  application_name: "rman-system",
});

systemPool.on("error", (err) => {
  console.error("postgres system pool error:", err.message);
});

module.exports = { systemPool };

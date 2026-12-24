"use strict";

/**
 * systemPool — connection pool for the few legitimate cross-tenant paths.
 *
 * It logs in as `rman_system` (NOSUPERUSER, BYPASSRLS; migration 93). Use it
 * only where the tenant is not known yet or the job is deliberately global,
 * and always with an explicit tenant predicate on the rows you read or write.
 *
 * Allowlist (12 paths; past 12 is stop trigger S1):
 *   1. health check            db/pool.js checkDatabase()
 *   2. authentication          controllers/auth.js login(), services/auth-session.js
 *   3. public tenant lookup    menu.publicMenu, orders.createPublicOrder,
 *                              orders.publicOrderStatus, aggregators.intakeOrder
 *   4. failed-print sweep      lib/print-alerts.js
 *   5. error-log retention     lib/error-log.js prune()
 *   6. no-show sweep           controllers/reservations.js markNoShows()
 *   7. ZATCA retry sweep       controllers/invoices.js processDueSubmissions()
 *   8. email schedule sweep    controllers/email-schedules.js processDueSchedules()
 *   9. ops mail sweeps         services/ops-mail.js
 *  10. manager alert sweep     services/manager-alerts.js runAlertSweep()
 *  11. aggregator push sweep   controllers/aggregators.js pushPending()
 *  12. expiry waste sweep      controllers/inventory.js runExpirySweep()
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

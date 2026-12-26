"use strict";

const { systemPool } = require("../db/system-pool");

/**
 * An archived restaurant is closed: no login, no refreshed session, no active
 * token, and no public menu or ordering. The lookup uses systemPool because a
 * public request has no tenant context yet; it reads the tenant row itself by
 * its own id.
 */
async function isTenantArchived(restaurantId) {
  if (!restaurantId) return false;
  const result = await systemPool.query(
    "SELECT archived_at FROM restaurants WHERE id = $1",
    [restaurantId]
  );
  return Boolean(result.rows[0] && result.rows[0].archived_at);
}

function tenantArchived(res) {
  return res.status(403).json({
    error: { code: "tenant_archived", message: "tenant is archived" },
  });
}

module.exports = { isTenantArchived, tenantArchived };

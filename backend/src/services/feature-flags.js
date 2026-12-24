"use strict";

const { systemPool } = require("../db/system-pool");

async function getFlag(restaurantId, key, defaultValue = false) {
  const { rows } = await systemPool.query(
    `SELECT enabled FROM tenant_feature_flags WHERE restaurant_id = $1 AND key = $2`,
    [restaurantId, key]
  );
  return rows.length ? rows[0].enabled : defaultValue;
}

async function setFlag(restaurantId, key, enabled) {
  const { rows } = await systemPool.query(
    `INSERT INTO tenant_feature_flags (restaurant_id, key, enabled)
     VALUES ($1, $2, $3)
     ON CONFLICT (restaurant_id, key)
     DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()
     RETURNING key, enabled`,
    [restaurantId, key, enabled]
  );
  return rows[0];
}

async function listFlags(restaurantId) {
  const { rows } = await systemPool.query(
    `SELECT key, enabled, updated_at FROM tenant_feature_flags WHERE restaurant_id = $1 ORDER BY key`,
    [restaurantId]
  );
  return rows;
}

module.exports = { getFlag, setFlag, listFlags };
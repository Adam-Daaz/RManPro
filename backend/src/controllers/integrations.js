"use strict";

const { pool } = require("../db/pool");
const { runWithTenant } = require("../db/tenant-context");
const {
  hashApiKey,
  generateApiKey,
  generateWebhookSecret,
} = require("../services/integrations");

async function createApiKey(req, res) {
  const { name, scopes } = req.body || {};
  if (!name) {
    return res.status(400).json({ error: { code: "validation_error", message: "name is required" } });
  }

  const key = generateApiKey();
  const keyHash = hashApiKey(key);
  const prefix = key.slice(0, 12);
  const secret = generateWebhookSecret();
  const scopeList = Array.isArray(scopes) ? scopes : [];

  const result = await runWithTenant(req.restaurant_id, () =>
    pool.query(
      `INSERT INTO tenant_api_keys (restaurant_id, name, key_prefix, key_hash, scopes, webhook_secret)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, name, key_prefix, scopes, created_at`,
      [req.restaurant_id, name, prefix, keyHash, scopeList, secret]
    )
  );

  const row = result.rows[0];
  return res.status(201).json({
    id: row.id,
    name: row.name,
    key,
    key_prefix: row.key_prefix,
    scopes: row.scopes,
    webhook_secret: secret,
    created_at: row.created_at,
  });
}

async function listApiKeys(req, res) {
  const result = await runWithTenant(req.restaurant_id, () =>
    pool.query(
      `SELECT id, name, key_prefix, scopes, created_at, revoked_at
         FROM tenant_api_keys
        WHERE restaurant_id = $1
        ORDER BY created_at DESC`,
      [req.restaurant_id]
    )
  );
  return res.json({ keys: result.rows });
}

async function revokeApiKey(req, res) {
  const result = await runWithTenant(req.restaurant_id, () =>
    pool.query(
      `UPDATE tenant_api_keys
          SET revoked_at = now()
        WHERE id = $1 AND restaurant_id = $2 AND revoked_at IS NULL
        RETURNING id`,
      [req.params.id, req.restaurant_id]
    )
  );
  if (result.rows.length === 0) {
    return res.status(404).json({ error: { code: "not_found", message: "key not found" } });
  }
  return res.json({ revoked: true, id: result.rows[0].id });
}

module.exports = { createApiKey, listApiKeys, revokeApiKey };
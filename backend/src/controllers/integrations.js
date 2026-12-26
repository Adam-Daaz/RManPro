"use strict";

const z = require("zod");
const { pool } = require("../db/pool");
const { runWithTenant } = require("../db/tenant-context");
const { recordAudit } = require("../lib/audit");
const { handleError } = require("../lib/http-error");
const {
  ALLOWED_SCOPES,
  PREVIOUS_SECRET_GRACE_MS,
  hashApiKey,
  generateApiKey,
  generateWebhookSecret,
} = require("../services/integrations");

function validateScopes(scopes) {
  const list = Array.isArray(scopes) ? scopes : [];
  const invalid = list.filter((s) => !ALLOWED_SCOPES.includes(s));
  return { list, invalid };
}

async function createApiKey(req, res) {
  const { name, scopes, expires_at: expiresAtRaw } = req.body || {};
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: { code: "validation_error", message: "name is required" } });
  }
  const { list: scopeList, invalid } = validateScopes(scopes);
  if (invalid.length) {
    return res.status(400).json({
      error: {
        code: "validation_error",
        message: `unknown scope: ${invalid.join(", ")}`,
        allowed_scopes: ALLOWED_SCOPES,
      },
    });
  }
  let expiresAt = null;
  if (expiresAtRaw !== undefined && expiresAtRaw !== null && expiresAtRaw !== "") {
    const parsed = new Date(expiresAtRaw);
    if (Number.isNaN(parsed.getTime()) || parsed <= new Date()) {
      return res.status(400).json({
        error: { code: "validation_error", message: "expires_at must be a future date" },
      });
    }
    expiresAt = parsed;
  }

  const key = generateApiKey();
  const keyHash = hashApiKey(key);
  const prefix = key.slice(0, 12);
  const secret = generateWebhookSecret();

  try {
    const body = await runWithTenant(req.restaurant_id, async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await client.query(
          `INSERT INTO tenant_api_keys
             (restaurant_id, name, key_prefix, key_hash, scopes, webhook_secret, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id, name, key_prefix, scopes, expires_at, created_at`,
          [req.restaurant_id, String(name).trim(), prefix, keyHash, scopeList, secret, expiresAt]
        );
        const row = result.rows[0];
        await recordAudit(client, {
          restaurant_id: req.restaurant_id,
          user: req.user,
          action: "integration.key_created",
          entity_type: "api_key",
          entity_id: row.id,
          details: { name: row.name, key_prefix: row.key_prefix, scopes: row.scopes, expires_at: row.expires_at },
        });
        await client.query("COMMIT");
        return row;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    });

    return res.status(201).json({
      id: body.id,
      name: body.name,
      key,
      key_prefix: body.key_prefix,
      scopes: body.scopes,
      webhook_secret: secret,
      expires_at: body.expires_at,
      created_at: body.created_at,
    });
  } catch (err) {
    return handleError(res, err, req);
  }
}

async function listApiKeys(req, res) {
  const result = await runWithTenant(req.restaurant_id, () =>
    pool.query(
      `SELECT id, name, key_prefix, scopes, created_at, expires_at, last_used_at,
              rotated_from, revoked_at, revoked_reason
         FROM tenant_api_keys
        WHERE restaurant_id = $1
        ORDER BY created_at DESC`,
      [req.restaurant_id]
    )
  );
  return res.json({ keys: result.rows });
}

async function revokeApiKey(req, res) {
  const { id } = req.params;
  if (!z.guid().safeParse(id).success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid key id" } });
  }
  try {
    const revokedId = await runWithTenant(req.restaurant_id, async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await client.query(
          `UPDATE tenant_api_keys
              SET revoked_at = now(), revoked_reason = 'revoked'
            WHERE id = $1 AND restaurant_id = $2 AND revoked_at IS NULL
            RETURNING id, name, key_prefix`,
          [id, req.restaurant_id]
        );
        if (result.rows.length === 0) {
          await client.query("ROLLBACK");
          return null;
        }
        const row = result.rows[0];
        await recordAudit(client, {
          restaurant_id: req.restaurant_id,
          user: req.user,
          action: "integration.key_revoked",
          entity_type: "api_key",
          entity_id: row.id,
          details: { name: row.name, key_prefix: row.key_prefix, reason: "revoked" },
        });
        await client.query("COMMIT");
        return row.id;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    });
    if (!revokedId) {
      return res.status(404).json({ error: { code: "not_found", message: "key not found" } });
    }
    return res.json({ revoked: true, id: revokedId });
  } catch (err) {
    return handleError(res, err, req);
  }
}

/**
 * POST /api/integrations/keys/:id/rotate
 *
 * Creates a new key with the same name, scopes and expiry, and revokes the old
 * one in the same transaction. The new row keeps the old webhook secret as
 * previous_webhook_secret for 24 hours so in-flight signatures still verify.
 */
async function rotateApiKey(req, res) {
  const { id } = req.params;
  if (!z.guid().safeParse(id).success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid key id" } });
  }
  const key = generateApiKey();
  const secret = generateWebhookSecret();
  const prefix = key.slice(0, 12);

  try {
    const row = await runWithTenant(req.restaurant_id, async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const old = await client.query(
          `SELECT id, name, scopes, expires_at, webhook_secret
             FROM tenant_api_keys
            WHERE id = $1 AND restaurant_id = $2 AND revoked_at IS NULL
            FOR UPDATE`,
          [id, req.restaurant_id]
        );
        if (old.rows.length === 0) {
          await client.query("ROLLBACK");
          return null;
        }
        const prev = old.rows[0];
        const inserted = await client.query(
          `INSERT INTO tenant_api_keys
             (restaurant_id, name, key_prefix, key_hash, scopes, webhook_secret, expires_at,
              rotated_from, previous_webhook_secret, previous_secret_expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() + ($10::int * interval '1 millisecond'))
           RETURNING id, name, key_prefix, scopes, expires_at, created_at, rotated_from,
                     previous_secret_expires_at`,
          [
            req.restaurant_id,
            prev.name,
            prefix,
            hashApiKey(key),
            prev.scopes,
            secret,
            prev.expires_at,
            prev.id,
            prev.webhook_secret,
            PREVIOUS_SECRET_GRACE_MS,
          ]
        );
        const created = inserted.rows[0];
        await client.query(
          `UPDATE tenant_api_keys
              SET revoked_at = now(), revoked_reason = 'rotated'
            WHERE id = $1 AND restaurant_id = $2`,
          [prev.id, req.restaurant_id]
        );
        await recordAudit(client, {
          restaurant_id: req.restaurant_id,
          user: req.user,
          action: "integration.key_rotated",
          entity_type: "api_key",
          entity_id: created.id,
          details: {
            name: created.name,
            key_prefix: created.key_prefix,
            rotated_from: prev.id,
            previous_secret_expires_at: created.previous_secret_expires_at,
          },
        });
        await client.query("COMMIT");
        return created;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    });

    if (!row) {
      return res.status(404).json({ error: { code: "not_found", message: "key not found or revoked" } });
    }
    return res.status(201).json({
      id: row.id,
      name: row.name,
      key,
      key_prefix: row.key_prefix,
      scopes: row.scopes,
      webhook_secret: secret,
      rotated_from: row.rotated_from,
      previous_secret_expires_at: row.previous_secret_expires_at,
      expires_at: row.expires_at,
      created_at: row.created_at,
    });
  } catch (err) {
    return handleError(res, err, req);
  }
}

module.exports = { createApiKey, listApiKeys, revokeApiKey, rotateApiKey };

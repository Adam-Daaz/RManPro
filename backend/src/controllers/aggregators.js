"use strict";

/**
 * Atlas phase 10 — aggregator orders.
 *
 * HungerStation, Jahez and Talabat send an order to one endpoint. The channel
 * key names the restaurant, the menu map turns the partner's item codes into
 * our menu items, and the order is created through the same insert path as the
 * till, so stock, tax and kitchen tickets behave the same.
 *
 * Every status change of an aggregated order waits in `aggregator_status_pushes`
 * and a worker sends it to the partner's webhook. A failed push stays pending
 * with its error, so nothing is silently lost.
 *
 * No partner credential is required to run the code; a channel is created by a
 * manager, who receives its key once.
 */

const crypto = require("node:crypto");
const { pool } = require("../db/pool");
const { runWithTenant } = require("../db/tenant-context");
const { systemPool } = require("../db/system-pool");
const { handleError } = require("../lib/http-error");
const { insertOrderWithItems } = require("./orders");
const { isTenantArchived, tenantArchived } = require("../services/tenant-status");

const PROVIDERS = ["hungerstation", "jahez", "talabat"];
const MAX_PUSH_ATTEMPTS = 10;

function hashKey(key) {
  return crypto.createHash("sha256").update(String(key)).digest("hex");
}

function newKey() {
  return `rman_${crypto.randomBytes(24).toString("hex")}`;
}

function isUuid(value) {
  return /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u.test(
    String(value || "")
  );
}

/** GET /api/aggregators - channels of this restaurant, without the key. */
async function listChannels(req, res) {
  try {
    const result = await pool.query(
      `SELECT c.id, c.provider, c.is_enabled, c.webhook_url, c.branch_id,
              c.created_at, b.name AS branch_name,
              (SELECT COUNT(*)::int FROM aggregator_menu_map m WHERE m.channel_id = c.id) AS mapped_items,
              (SELECT COUNT(*)::int FROM aggregator_orders o WHERE o.channel_id = c.id) AS orders_count
         FROM aggregator_channels c
         LEFT JOIN branches b ON b.id = c.branch_id
        WHERE c.restaurant_id = $1
        ORDER BY c.provider`,
      [req.restaurant_id]
    );
    res.json({ channels: result.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

/** POST /api/aggregators - create or reset a channel. The key is shown once. */
async function createChannel(req, res) {
  const { provider, webhook_url = null, webhook_token = null, branch_id = null } =
    req.body || {};
  if (!PROVIDERS.includes(provider)) {
    return res.status(400).json({
      error: { code: "validation_error", message: `provider must be one of: ${PROVIDERS.join(", ")}` },
    });
  }
  if (branch_id && !isUuid(branch_id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
  }
  try {
    if (branch_id) {
      const owned = await pool.query(
        "SELECT 1 FROM branches WHERE id = $1 AND restaurant_id = $2",
        [branch_id, req.restaurant_id]
      );
      if (owned.rows.length === 0) {
        return res
          .status(400)
          .json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
      }
    }
    const key = newKey();
    const result = await pool.query(
      `INSERT INTO aggregator_channels
         (restaurant_id, provider, api_key_hash, webhook_url, webhook_token, branch_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (restaurant_id, provider) DO UPDATE
         SET api_key_hash = EXCLUDED.api_key_hash,
             webhook_url = COALESCE(EXCLUDED.webhook_url, aggregator_channels.webhook_url),
             webhook_token = COALESCE(EXCLUDED.webhook_token, aggregator_channels.webhook_token),
             branch_id = COALESCE(EXCLUDED.branch_id, aggregator_channels.branch_id),
             updated_at = now()
       RETURNING id, provider, is_enabled, webhook_url, branch_id, created_at`,
      [req.restaurant_id, provider, hashKey(key), webhook_url, webhook_token, branch_id]
    );
    // The clear key is returned here and never stored.
    res.status(201).json({ channel: result.rows[0], api_key: key });
  } catch (err) {
    handleError(res, err, req);
  }
}

/** PATCH /api/aggregators/:id */
async function updateChannel(req, res) {
  const { is_enabled, webhook_url, webhook_token, branch_id } = req.body || {};
  const sets = [];
  const params = [];
  const push = (sql, value) => {
    params.push(value);
    sets.push(`${sql} = $${params.length}`);
  };
  if (is_enabled !== undefined) push("is_enabled", is_enabled === true);
  if (webhook_url !== undefined) push("webhook_url", webhook_url || null);
  if (webhook_token !== undefined) push("webhook_token", webhook_token || null);
  if (branch_id !== undefined) {
    if (branch_id && !isUuid(branch_id)) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid branch_id" } });
    }
    push("branch_id", branch_id || null);
  }
  if (sets.length === 0) {
    return res.status(400).json({ error: { code: "validation_error", message: "nothing to update" } });
  }
  params.push(req.params.id, req.restaurant_id);
  try {
    const result = await pool.query(
      `UPDATE aggregator_channels SET ${sets.join(", ")}
        WHERE id = $${params.length - 1} AND restaurant_id = $${params.length}
        RETURNING id, provider, is_enabled, webhook_url, branch_id`,
      params
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "channel not found" } });
    }
    res.json({ channel: result.rows[0] });
  } catch (err) {
    handleError(res, err, req);
  }
}

/** PUT /api/aggregators/:id/map - one partner item code to one menu item. */
async function mapItem(req, res) {
  const { external_item_id, menu_item_id } = req.body || {};
  if (!external_item_id || !menu_item_id || !isUuid(menu_item_id)) {
    return res.status(400).json({
      error: { code: "validation_error", message: "external_item_id and menu_item_id are required" },
    });
  }
  try {
    const channel = await pool.query(
      "SELECT id FROM aggregator_channels WHERE id = $1 AND restaurant_id = $2",
      [req.params.id, req.restaurant_id]
    );
    if (channel.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "channel not found" } });
    }
    const menu = await pool.query(
      "SELECT id FROM menu_items WHERE id = $1 AND restaurant_id = $2",
      [menu_item_id, req.restaurant_id]
    );
    if (menu.rows.length === 0) {
      return res
        .status(400)
        .json({ error: { code: "validation_error", message: "invalid menu item for this restaurant", details: { menu_item_id } } });
    }
    const result = await pool.query(
      `INSERT INTO aggregator_menu_map (restaurant_id, channel_id, external_item_id, menu_item_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (channel_id, external_item_id)
       DO UPDATE SET menu_item_id = EXCLUDED.menu_item_id
       RETURNING id, external_item_id, menu_item_id`,
      [req.restaurant_id, req.params.id, String(external_item_id), menu_item_id]
    );
    res.json({ map: result.rows[0] });
  } catch (err) {
    handleError(res, err, req);
  }
}

/** GET /api/aggregators/:id/map - the item codes this channel maps. */
async function listMap(req, res) {
  try {
    const channel = await pool.query(
      "SELECT id FROM aggregator_channels WHERE id = $1 AND restaurant_id = $2",
      [req.params.id, req.restaurant_id]
    );
    if (channel.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "channel not found" } });
    }
    const result = await pool.query(
      `SELECT m.id, m.external_item_id, m.menu_item_id, mi.name AS item_name
         FROM aggregator_menu_map m
         JOIN menu_items mi ON mi.id = m.menu_item_id
        WHERE m.channel_id = $1
        ORDER BY m.external_item_id`,
      [req.params.id]
    );
    res.json({ items: result.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

/** GET /api/aggregators/orders - the intake log, newest first. */
async function listAggregatorOrders(req, res) {
  try {
    const result = await pool.query(
      `SELECT a.id, a.external_order_id, a.order_id, a.status, a.created_at,
              c.provider,
              (SELECT COUNT(*)::int FROM aggregator_status_pushes p
                WHERE p.aggregator_order_id = a.id AND p.pushed_at IS NULL) AS pending_pushes
         FROM aggregator_orders a
         JOIN aggregator_channels c ON c.id = a.channel_id
        WHERE a.restaurant_id = $1
        ORDER BY a.created_at DESC
        LIMIT 100`,
      [req.restaurant_id]
    );
    res.json({ orders: result.rows });
  } catch (err) {
    handleError(res, err, req);
  }
}

/**
 * POST /api/aggregators/:provider/orders - the partner intake.
 * The key is in `x-api-key`. A repeated partner order id returns the same bill.
 */
async function intakeOrder(req, res) {
  const provider = String(req.params.provider || "").toLowerCase();
  if (!PROVIDERS.includes(provider)) {
    return res.status(404).json({ error: { code: "not_found", message: "unknown provider" } });
  }
  const key = req.headers["x-api-key"];
  if (!key) {
    return res.status(401).json({ error: { code: "unauthorized", message: "x-api-key is required" } });
  }
  const body = req.body || {};
  const externalOrderId = String(body.external_order_id || "").trim();
  const items = Array.isArray(body.items) ? body.items : [];
  if (!externalOrderId || items.length === 0) {
    return res.status(400).json({
      error: { code: "validation_error", message: "external_order_id and items are required" },
    });
  }

  try {
    // Partner intake: the channel key names the tenant, so the lookup is
    // cross-tenant by design.
    const channel = await systemPool.query(
      "SELECT id, restaurant_id, branch_id, is_enabled FROM aggregator_channels WHERE provider = $1 AND api_key_hash = $2",
      [provider, hashKey(key)]
    );
    if (channel.rows.length === 0 || channel.rows[0].is_enabled === false) {
      return res.status(401).json({ error: { code: "unauthorized", message: "invalid channel key" } });
    }
    const ch = channel.rows[0];
    if (await isTenantArchived(ch.restaurant_id)) {
      return tenantArchived(res);
    }
    await runWithTenant(ch.restaurant_id, () =>
      intakeOrderForChannel(req, res, provider, body, externalOrderId, items, ch)
    );
  } catch (err) {
    handleError(res, err, req);
  }
}

async function intakeOrderForChannel(req, res, provider, body, externalOrderId, items, ch) {
  const existing = await pool.query(
      "SELECT order_id FROM aggregator_orders WHERE channel_id = $1 AND external_order_id = $2",
      [ch.id, externalOrderId]
    );
    if (existing.rows.length > 0) {
      return res.json({ order_id: existing.rows[0].order_id, duplicate: true });
    }

    const map = await pool.query(
      `SELECT m.external_item_id, m.menu_item_id, mi.price
         FROM aggregator_menu_map m
         JOIN menu_items mi ON mi.id = m.menu_item_id
        WHERE m.channel_id = $1`,
      [ch.id]
    );
    const byExternal = new Map(map.rows.map((row) => [row.external_item_id, row]));
    const lines = [];
    const unmapped = [];
    for (const item of items) {
      const externalId = String(item.external_item_id || item.id || "");
      const mapped = byExternal.get(externalId);
      const quantity = Number(item.quantity);
      if (!mapped) {
        unmapped.push(externalId);
        continue;
      }
      if (!Number.isFinite(quantity) || quantity <= 0) continue;
      // The partner price is what its guest paid; without one, the menu price
      // is used so a bill is never written at zero.
      const partnerPrice = Number(item.unit_price);
      lines.push({
        menu_item_id: mapped.menu_item_id,
        quantity,
        unit_price: partnerPrice > 0 ? partnerPrice : Number(mapped.price) || 0,
      });
    }
    if (unmapped.length > 0) {
      return res.status(400).json({
        error: {
          code: "unmapped_items",
          message: `no menu item for: ${unmapped.join(", ")}`,
        },
      });
    }
    if (lines.length === 0) {
      return res.status(400).json({ error: { code: "validation_error", message: "no valid items" } });
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { orderId } = await insertOrderWithItems(client, {
        restaurantId: ch.restaurant_id,
        userId: null,
        table_id: null,
        orderType: "delivery",
        branch_id: ch.branch_id || null,
        notes: `${provider} ${externalOrderId}${body.customer_name ? ` — ${body.customer_name}` : ""}`,
        delivery_address: body.delivery_address || null,
        items: lines,
      });
      await client.query(
        `INSERT INTO aggregator_orders
           (restaurant_id, channel_id, external_order_id, order_id, payload)
         VALUES ($1, $2, $3, $4, $5)`,
        [ch.restaurant_id, ch.id, externalOrderId, orderId, JSON.stringify(body)]
      );
      await client.query("COMMIT");
      res.status(201).json({ order_id: orderId, duplicate: false });
    } catch (err) {
      await client.query("ROLLBACK");
      if (err && err.status) {
        return res.status(err.status).json({
          error: { code: err.code || "validation_error", message: err.message },
        });
      }
      throw err;
    } finally {
      client.release();
    }
}

/**
 * Queue a status push for the partner. Called after an order status change;
 * an order that did not come from an aggregator finds no row and nothing
 * happens. Failures here never touch the order.
 */
async function queueStatusPush(orderId, status) {
  try {
    const found = await pool.query(
      `SELECT a.id, a.restaurant_id
         FROM aggregator_orders a
        WHERE a.order_id = $1 AND a.status = 'accepted'
        ORDER BY a.created_at DESC
        LIMIT 1`,
      [orderId]
    );
    if (found.rows.length === 0) return;
    await pool.query(
      `INSERT INTO aggregator_status_pushes (restaurant_id, aggregator_order_id, status)
       VALUES ($1, $2, $3)`,
      [found.rows[0].restaurant_id, found.rows[0].id, String(status)]
    );
  } catch (err) {
    /* a push row is a nicety, never a reason to fail a sale */
  }
}

/**
 * Send pending pushes to the partner webhook. Returns { sent, failed, skipped }.
 * No webhook means the row stays pending until one is set.
 */
async function pushPending(restaurantId) {
  const result = { sent: 0, failed: 0, skipped: 0 };
  const params = [];
  let where = "WHERE p.pushed_at IS NULL AND p.attempts < $1";
  params.push(MAX_PUSH_ATTEMPTS);
  if (restaurantId) {
    params.push(restaurantId);
    where += ` AND p.restaurant_id = $${params.length}`;
  }
  // Scheduler path: find pending pushes across tenants, then update each row
  // inside its own tenant context.
  const pending = await systemPool.query(
    `SELECT p.id, p.restaurant_id, p.status, p.attempts, a.external_order_id, c.provider, c.webhook_url, c.webhook_token
       FROM aggregator_status_pushes p
       JOIN aggregator_orders a ON a.id = p.aggregator_order_id
       JOIN aggregator_channels c ON c.id = a.channel_id
      ${where}
      ORDER BY p.created_at
      LIMIT 50`,
    params
  );

  for (const row of pending.rows) {
    if (!row.webhook_url) {
      result.skipped += 1;
      continue;
    }
    try {
      const response = await fetch(row.webhook_url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(row.webhook_token ? { Authorization: `Bearer ${row.webhook_token}` } : {}),
        },
        body: JSON.stringify({
          external_order_id: row.external_order_id,
          status: row.status,
          provider: row.provider,
        }),
      });
      if (!response.ok) throw new Error(`partner answered ${response.status}`);
      await runWithTenant(row.restaurant_id, () =>
        pool.query(
          "UPDATE aggregator_status_pushes SET pushed_at = now(), attempts = attempts + 1, last_error = NULL WHERE id = $1 AND restaurant_id = $2",
          [row.id, row.restaurant_id]
        )
      );
      result.sent += 1;
    } catch (err) {
      await runWithTenant(row.restaurant_id, () =>
        pool.query(
          "UPDATE aggregator_status_pushes SET attempts = attempts + 1, last_error = $2 WHERE id = $1 AND restaurant_id = $3",
          [row.id, String(err.message || "push failed").slice(0, 300), row.restaurant_id]
        )
      );
      result.failed += 1;
    }
  }
  return result;
}

module.exports = {
  listChannels,
  createChannel,
  updateChannel,
  mapItem,
  listMap,
  listAggregatorOrders,
  intakeOrder,
  queueStatusPush,
  pushPending,
  hashKey,
  PROVIDERS,
  MAX_PUSH_ATTEMPTS,
};

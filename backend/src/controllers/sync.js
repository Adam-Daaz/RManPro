"use strict";

const { pool } = require("../db/pool");
const z = require("zod");
const { insertOrderWithItems, resolveCustomer } = require("./orders");

// A till that has been offline for a day comes back with a queue of orders.
// Twenty is more than a busy shift parks offline, and keeps one request short
// enough that a timeout does not throw away twenty successes.
const MAX_ORDERS_PER_BATCH = 20;

// Per table and per call. A catalog is thousands of rows at most; the cap only
// exists so a broken query cannot return an unbounded body.
const CATALOG_LIMIT = 5000;

const catalogItemSchema = z.object({
  menu_item_id: z.string().guid().optional(),
  quantity: z.number().positive(),
  unit_price: z.number().nonnegative().optional(),
  // What the till displayed. The server bills the live price and reports the gap.
  expected_unit_price: z.number().nonnegative().optional(),
  split_id: z.string().guid().optional(),
});

const catalogOrderSchema = z.object({
  client_uuid: z.string().guid(),
  table_id: z.string().guid().optional().nullable(),
  branch_id: z.string().guid().optional().nullable(),
  order_type: z.enum(["dine_in", "takeaway", "delivery"]).optional(),
  delivery_address: z.string().trim().optional().nullable(),
  delivery_fee: z.number().nonnegative().optional(),
  customer_phone: z.string().trim().optional().nullable(),
  customer_id: z.string().guid().optional().nullable(),
  notes: z.string().trim().optional().nullable(),
  items: z.array(catalogItemSchema).min(1),
});

const batchSchema = z.object({
  batch_id: z.string().guid(),
  orders: z.array(catalogOrderSchema).min(1).max(MAX_ORDERS_PER_BATCH),
});

const TABLES = {
  categories: {
    columns: "id, name, name_en, station, sort_order, is_active, updated_at",
    order: "updated_at, id",
  },
  items: {
    columns:
      "id, category_id, code, name, name_en, description, price, is_available, is_active, sort_order, course, course_sort, image_url, updated_at",
    table: "menu_items",
    order: "updated_at, id",
  },
  modifier_groups: {
    columns:
      "id, name, selection_type, min_select, max_select, required, sort_order, is_active, updated_at",
    order: "updated_at, id",
  },
  modifiers: {
    columns: "id, group_id, name, price_delta, is_size, is_available, sort_order, updated_at",
    order: "updated_at, id",
  },
  item_modifier_groups: {
    columns:
      "id, menu_item_id, group_id, min_select_override, max_select_override, sort_order, updated_at",
    table: "menu_item_modifier_groups",
    order: "updated_at, id",
  },
};

/**
 * GET /api/sync/catalog?since= - the catalog, or only what moved since `since`.
 *
 * `since` is inclusive on `updated_at`: a row written exactly at the boundary is
 * sent twice rather than lost, and the client upserts by id. Deleted rows are
 * not filtered out — a soft-deleted item arrives with `is_active: false`, which
 * is how the till learns to drop it.
 */
async function syncCatalog(req, res) {
  const { since } = req.query;

  let sinceDate = null;
  if (since) {
    sinceDate = new Date(since);
    if (Number.isNaN(sinceDate.getTime())) {
      return res.status(400).json({
        error: { code: "validation_error", message: "since must be an ISO timestamp" },
      });
    }
  }

  // Taken before reading, so a row written while this request runs is picked up
  // by the next one instead of being skipped by a cursor that jumped ahead.
  const clock = await pool.query("SELECT now() AS now");
  const serverTime = clock.rows[0].now;

  const params = [req.restaurant_id];
  let filter = "";
  if (sinceDate) {
    params.push(sinceDate.toISOString());
    filter = ` AND updated_at >= $${params.length}::timestamptz`;
  }
  params.push(CATALOG_LIMIT);
  const limitParam = `$${params.length}`;

  const result = { full: !sinceDate, since: sinceDate ? sinceDate.toISOString() : null, deleted_items: [] };
  let truncated = false;
  let latest = sinceDate;

  for (const [key, spec] of Object.entries(TABLES)) {
    const rows = await pool.query(
      `SELECT ${spec.columns}
         FROM ${spec.table || key}
        WHERE restaurant_id = $1${filter}
        ORDER BY ${spec.order}
        LIMIT ${limitParam}`,
      params
    );
    result[key] = rows.rows;
    if (rows.rows.length === CATALOG_LIMIT) truncated = true;
    for (const row of rows.rows) {
      const stamp = new Date(row.updated_at);
      if (!latest || stamp > latest) latest = stamp;
    }
  }

  // Hard-deleted rows (demo reset, tenant purge, direct DELETE) never appear
  // in the delta above. Send their ids so device caches can drop them.
  if (sinceDate) {
    const deleted = await pool.query(
      `SELECT row_id FROM catalog_deletions
        WHERE restaurant_id = $1 AND deleted_at >= $2`,
      [req.restaurant_id, sinceDate.toISOString()]
    );
    result.deleted_items = deleted.rows.map((r) => r.row_id);
  }

  result.server_time = new Date(serverTime).toISOString();
  result.truncated = truncated;
  // When truncated, advance to the newest row actually returned so the next
  // call continues from there; otherwise the snapshot time is the safe cursor.
  result.next_since = truncated && latest ? latest.toISOString() : result.server_time;

  res.json(result);
}

async function currentOrderForClient(client, restaurantId, clientUuid) {
  const existing = await client.query(
    `SELECT id, status, grand_total FROM orders
      WHERE restaurant_id = $1 AND client_uuid = $2`,
    [restaurantId, clientUuid]
  );
  return existing.rows[0] || null;
}

/**
 * Apply one queued order in its own transaction.
 *
 * Returns a result object instead of throwing: a bad entry in the batch must not
 * take the rest of the queue with it, and the till needs to know which entries
 * it may drop and which it has to fix.
 */
async function applyQueuedOrder(entry, restaurantId, userId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Same checkout delivered twice: report it, do not sell it twice.
    const duplicate = await currentOrderForClient(client, restaurantId, entry.client_uuid);
    if (duplicate) {
      await client.query("ROLLBACK");
      return {
        client_uuid: entry.client_uuid,
        status: "duplicate",
        order_id: duplicate.id,
        grand_total: Number(duplicate.grand_total),
      };
    }

    const orderType = entry.order_type || (entry.table_id ? "dine_in" : "takeaway");
    if (orderType === "dine_in" && !entry.table_id) {
      await client.query("ROLLBACK");
      return {
        client_uuid: entry.client_uuid,
        status: "conflict",
        code: "validation_error",
        message: "table_id is required for dine_in orders",
      };
    }
    if (orderType === "delivery" && !entry.delivery_address) {
      await client.query("ROLLBACK");
      return {
        client_uuid: entry.client_uuid,
        status: "conflict",
        code: "validation_error",
        message: "delivery_address is required for delivery orders",
      };
    }

    const customerRow = await resolveCustomer(restaurantId, {
      customer_id: entry.customer_id,
      customer_phone: entry.customer_phone,
    });

    const { order, orderId, warnings } = await insertOrderWithItems(client, {
      restaurantId,
      userId,
      table_id: entry.table_id,
      branch_id: entry.branch_id || null,
      orderType,
      customer_id: entry.customer_id,
      customerRow,
      delivery_address: entry.delivery_address,
      delivery_fee: entry.delivery_fee,
      notes: entry.notes,
      items: entry.items,
      client_uuid: entry.client_uuid,
      // The guest already paid at the till; a sold-out flag set since is a
      // warning for the kitchen, not a reason to drop the sale.
      allowUnavailable: true,
    });

    await client.query("COMMIT");

    try {
      const { fanout } = require("../ws/fanout");
      fanout.publish(`restaurant:${restaurantId}`, {
        type: "order:new",
        orderId,
        status: "pending",
        restaurant_id: restaurantId,
      });
    } catch (e) {
      // WebSocket broadcast is optional (not available in tests); ignore.
    }

    return {
      client_uuid: entry.client_uuid,
      status: "created",
      order_id: orderId,
      grand_total: Number(order.grand_total),
      subtotal: Number(order.subtotal),
      tax_amount: Number(order.tax_amount),
      warnings,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    // A concurrent replay of the same checkout lost the race on the unique
    // (restaurant_id, client_uuid) index: the order exists, so this is a duplicate.
    if (err.code === "23505" && err.constraint === "uq_orders_client_uuid") {
      const duplicate = await currentOrderForClient(pool, restaurantId, entry.client_uuid);
      return {
        client_uuid: entry.client_uuid,
        status: "duplicate",
        order_id: duplicate ? duplicate.id : null,
        grand_total: duplicate ? Number(duplicate.grand_total) : null,
      };
    }
    return {
      client_uuid: entry.client_uuid,
      status: "conflict",
      code: err.code === "23505" ? "conflict" : err.code || "internal_error",
      message: err.message,
      details: err.details || null,
    };
  } finally {
    client.release();
  }
}

/**
 * POST /api/sync/orders - flush a queue of offline checkouts.
 *
 * Each order is atomic on its own, so one rejected entry does not undo the ones
 * already written. `batch_id` makes the whole flush idempotent: repeating the
 * same batch returns the stored results and writes nothing new.
 */
async function syncOrders(req, res) {
  const parsed = batchSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: { code: "validation_error", message: "invalid input", details: parsed.error.format() },
    });
  }

  const { batch_id, orders } = parsed.data;
  const restaurantId = req.restaurant_id;

  const previous = await pool.query(
    `SELECT results, created_at FROM sync_batches WHERE restaurant_id = $1 AND batch_id = $2`,
    [restaurantId, batch_id]
  );
  if (previous.rows.length > 0) {
    return res.status(200).json({
      batch_id,
      replayed: true,
      applied_at: previous.rows[0].created_at,
      results: previous.rows[0].results,
    });
  }

  const results = [];
  for (const entry of orders) {
    results.push(await applyQueuedOrder(entry, restaurantId, req.user.sub));
  }

  const stored = await pool.query(
    `INSERT INTO sync_batches (restaurant_id, batch_id, created_by, results)
     VALUES ($1, $2, $3, $4::jsonb)
     ON CONFLICT (restaurant_id, batch_id) DO NOTHING
     RETURNING results, created_at`,
    [restaurantId, batch_id, req.user.sub, JSON.stringify(results)]
  );

  // Another request stored the same batch first: answer from its record so both
  // callers see one set of results.
  if (stored.rows.length === 0) {
    const winner = await pool.query(
      `SELECT results, created_at FROM sync_batches WHERE restaurant_id = $1 AND batch_id = $2`,
      [restaurantId, batch_id]
    );
    return res.status(200).json({
      batch_id,
      replayed: true,
      applied_at: winner.rows[0].created_at,
      results: winner.rows[0].results,
    });
  }

  const count = (status) => results.filter((r) => r.status === status).length;
  res.status(200).json({
    batch_id,
    replayed: false,
    applied_at: stored.rows[0].created_at,
    summary: {
      received: results.length,
      created: count("created"),
      duplicates: count("duplicate"),
      conflicts: count("conflict"),
    },
    results,
  });
}

module.exports = { syncCatalog, syncOrders, MAX_ORDERS_PER_BATCH };

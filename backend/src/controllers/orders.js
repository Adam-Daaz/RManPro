"use strict";

const { handleError } = require("../lib/http-error");

const crypto = require("node:crypto");
const { pool } = require("../db/pool");
const { runWithTenant } = require("../db/tenant-context");
const { systemPool } = require("../db/system-pool");
const { recordAudit } = require("../lib/audit");
const { notifyLowStock } = require("../services/alerts");
const { computeLineTax, roundMoney, taxSettings } = require("../services/tax");
const { emailInvoice } = require("../services/invoice-mail");
const { enqueueKitchenTickets } = require("../services/kitchen-tickets");
const { CANCEL_DISPOSITIONS } = require("../schemas/order-item-status");
const { openingGate } = require("./checklists");
const { isTenantArchived, tenantArchived } = require("../services/tenant-status");

// Helper: recalculate order totals via the DB-side recalc_order_total() function,
// which is the single source of truth for subtotal/tax_amount/grand_total.
async function recalculateOrderTotals(orderId, client = pool) {
  await client.query("SELECT recalc_order_total($1)", [orderId]);
}

// Confirmation deducts the materials of an order. A cancel can only undo that
// deduction by returning or wasting, so the caller must choose once the stock
// is out. The usage row is the mark of that deduction.
async function orderStockDeducted(client, restaurantId, orderId) {
  const result = await client.query(
    `SELECT EXISTS (
       SELECT 1 FROM inventory_transactions
        WHERE restaurant_id = $1 AND order_id = $2 AND type = 'usage'
     ) AS deducted`,
    [restaurantId, orderId]
  );
  return Boolean(result.rows[0] && result.rows[0].deducted);
}

function dispositionRequired(res) {
  return res.status(400).json({
    error: {
      code: "disposition_required",
      message: "a confirmed order needs disposition return or waste",
    },
  });
}

// A typed failure the caller can turn into its own response: the HTTP route
// answers 400, the sync route reports it as a per-order conflict.
function orderError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

/**
 * Find or create the customer for an order. Kept outside the transaction: a
 * customer that ends up unused is harmless, a rolled-back order is not.
 */
async function resolveCustomer(restaurantId, { customer_id, customer_phone }) {
  if (customer_id) {
    const c = await pool.query(
      "SELECT id, phone FROM customers WHERE id = $1 AND restaurant_id = $2",
      [customer_id, restaurantId]
    );
    if (c.rows.length > 0) return c.rows[0];
  }
  if (customer_phone) {
    const c = await pool.query(
      "SELECT id, phone FROM customers WHERE phone = $1 AND restaurant_id = $2",
      [customer_phone, restaurantId]
    );
    if (c.rows.length > 0) return c.rows[0];
    const created = await pool.query(
      `INSERT INTO customers (restaurant_id, phone, loyalty_points)
       VALUES ($2, $1, 0)
       RETURNING id, phone`,
      [customer_phone, restaurantId]
    );
    return created.rows[0];
  }
  return null;
}

/**
 * Insert one order and its lines inside an open transaction.
 *
 * Shared by the single-order route and the offline batch, so a replayed queue
 * writes the same rows, totals and table state as a live till.
 *
 * When a line carries `expected_unit_price` (the price the till showed), it is
 * compared with the live menu price: the line is billed at the live price and
 * the difference comes back as a `price_mismatch` warning instead of failing
 * the sale after the food has been served.
 */
async function insertOrderWithItems(
  client,
  {
    restaurantId,
    userId,
    table_id,
    orderType,
    customer_id,
    customerRow,
    delivery_address,
    delivery_fee,
    notes,
    items,
    client_uuid,
    branch_id,
    // A queued offline sale has already been paid for: refusing it because the
    // kitchen flagged the item meanwhile would lose money the guest handed over.
    allowUnavailable = false,
  }
) {
  if (table_id) {
    const tableCheck = await client.query(
      "SELECT 1 FROM tables WHERE id = $1 AND restaurant_id = $2",
      [table_id, restaurantId]
    );
    if (tableCheck.rows.length === 0) {
      throw orderError(400, "validation_error", "invalid table for this restaurant");
    }
  }

  // Default to the restaurant's default branch when none is supplied.
  let resolvedBranchId = branch_id;
  if (!resolvedBranchId) {
    const def = await client.query(
      "SELECT id FROM branches WHERE restaurant_id = $1 AND is_default = TRUE LIMIT 1",
      [restaurantId]
    );
    resolvedBranchId = def.rows[0] ? def.rows[0].id : null;
    if (!resolvedBranchId) {
      const any = await client.query(
        "SELECT id FROM branches WHERE restaurant_id = $1 ORDER BY created_at ASC LIMIT 1",
        [restaurantId]
      );
      resolvedBranchId = any.rows[0] ? any.rows[0].id : null;
    }
  }
  // Branch must belong to this restaurant, even on the offline replay path.
  if (resolvedBranchId) {
    const branchCheck = await client.query(
      "SELECT 1 FROM branches WHERE id = $1 AND restaurant_id = $2",
      [resolvedBranchId, restaurantId]
    );
    if (branchCheck.rows.length === 0) {
      throw orderError(400, "validation_error", "invalid branch for this restaurant");
    }
  }

  // The restaurant's VAT settings are snapshotted onto every line below, so a
  // later rate change cannot rewrite an already-issued order.
  const vat = await taxSettings(client, restaurantId);

  const orderResult = await client.query(
    `INSERT INTO orders (restaurant_id, table_id, customer_id, order_type, delivery_address, delivery_fee, status, notes, shift_id, created_by, client_uuid, branch_id, tax_mode, tax_rate)
     VALUES ($4, $1, $2, $6, $7, $8, 'pending', $3,
             (SELECT id FROM shifts WHERE status = 'open' AND restaurant_id = $4
               ORDER BY CASE WHEN staff_id = $5 THEN 0 ELSE 1 END, opened_at DESC LIMIT 1),
             $5, $9, $10, $11, $12)
     RETURNING id, status, subtotal, discount_total, tax_amount, grand_total, restaurant_id`,
    [
      table_id || null,
      customerRow ? customerRow.id : (customer_id || null),
      notes || null,
      restaurantId,
      userId,
      orderType,
      delivery_address || null,
      delivery_fee || 0,
      client_uuid || null,
      resolvedBranchId,
      vat.taxMode,
      vat.taxRate,
    ]
  );
  const order = orderResult.rows[0];
  const orderId = order.id;
  const warnings = [];

  for (const it of items) {
    const { menu_item_id, quantity, unit_price, split_id } = it;
    let chargedPrice = Number(unit_price || 0);

    // A menu item from another restaurant must never leak its name or be sold here.
    if (menu_item_id) {
      const menuCheck = await client.query(
        `SELECT mi.name, mi.price AS base_price, bp.price AS branch_price, COALESCE(bp.price, mi.price) AS price, mi.is_available
           FROM menu_items mi
           LEFT JOIN menu_item_branch_prices bp
             ON bp.menu_item_id = mi.id AND bp.branch_id = $3 AND bp.restaurant_id = mi.restaurant_id
          WHERE mi.id = $1 AND mi.restaurant_id = $2`,
        [menu_item_id, restaurantId, resolvedBranchId]
      );
      if (menuCheck.rows.length === 0) {
        const err = orderError(400, "validation_error", "invalid menu item for this restaurant");
        err.details = { menu_item_id };
        throw err;
      }
      if (menuCheck.rows[0].is_available === false && !allowUnavailable) {
        throw orderError(409, "item_unavailable", `${menuCheck.rows[0].name} is out of stock`);
      }
      const basePrice = Number(menuCheck.rows[0].base_price);
      const branchPrice = menuCheck.rows[0].branch_price !== null && menuCheck.rows[0].branch_price !== undefined
        ? Number(menuCheck.rows[0].branch_price)
        : null;
      const livePrice = branchPrice !== null ? branchPrice : basePrice;
      const hasBranchOverride = branchPrice !== null;
      const tillSentPrice = it.expected_unit_price != null;
      if (tillSentPrice && Number(it.expected_unit_price) !== livePrice) {
        warnings.push({
          code: "price_mismatch",
          menu_item_id,
          client_price: Number(it.expected_unit_price),
          server_price: livePrice,
        });
      }
      // Use the server's live price when a branch override exists or the till
      // sent an expected price; otherwise keep the client-supplied unit price.
      if (hasBranchOverride || tillSentPrice) {
        chargedPrice = livePrice;
      }
    }

    // Menu prices are what the guest was told; for an inclusive restaurant VAT
    // is backed out of that price, otherwise it is added on top. Either way the
    // line stores net + tax + rate, and grand_total comes from their sum.
    const lineGross = roundMoney(Number(quantity) * chargedPrice);
    const lineTax = computeLineTax({
      gross: lineGross,
      taxRate: vat.taxRate,
      taxMode: vat.taxMode,
    });

    await client.query(
      `INSERT INTO order_items (restaurant_id, order_id, menu_item_id, name_snapshot, unit_price, qty, line_total, line_discount, line_tax_rate, line_tax_amount, modifier_delta, split_id)
       VALUES ($7, $1, $2, COALESCE((SELECT name FROM menu_items WHERE id = $2 AND restaurant_id = $7), 'Item'), $4, $3, $5, 0, $6, $8, 0, $9)`,
      [
        orderId,
        menu_item_id,
        quantity,
        chargedPrice,
        lineTax.net,
        lineTax.rate,
        restaurantId,
        lineTax.tax,
        split_id || null,
      ]
    );
  }

  // Service charge is a percentage of the line net, fixed at creation like the
  // tax snapshot. recalc_order_total adds the VAT on it (and on the delivery
  // fee) according to the restaurant's tax mode.
  if (vat.serviceChargeRate > 0) {
    await client.query(
      "UPDATE orders SET service_charge = ROUND(subtotal * $2, 2) WHERE id = $1 AND restaurant_id = $3",
      [orderId, vat.serviceChargeRate, restaurantId]
    );
  }

  await recalculateOrderTotals(orderId, client);

  const totalsResult = await client.query(
    "SELECT subtotal, discount_total, tax_amount, grand_total FROM orders WHERE id = $1 AND restaurant_id = $2",
    [orderId, restaurantId]
  );
  const totals = totalsResult.rows[0] || {};
  order.subtotal = totals.subtotal;
  order.discount_total = totals.discount_total;
  order.tax_amount = totals.tax_amount;
  order.grand_total = totals.grand_total;

  // mark table as occupied (first order on this table)
  if (table_id) {
    await client.query(
      `UPDATE tables SET status = 'occupied' WHERE id = $1 AND status = 'free' AND restaurant_id = $2`,
      [table_id, restaurantId]
    );
  }

  // One ticket per production unit, written in this same transaction (a no-op
  // unless the restaurant enabled auto_kitchen_tickets).
  await enqueueKitchenTickets(client, { restaurantId, orderId });

  return { order, orderId, warnings };
}

// POST /api/orders - Create new order
async function createOrder(req, res) {
  const {
    table_id,
    order_type,
    delivery_address,
    delivery_fee,
    customer_phone,
    customer_id,
    items,
    notes,
    idempotency_key,
    branch_id,
  } = req.body;

  const orderType = order_type || (table_id ? "dine_in" : "takeaway");

  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({
      error: { code: "validation_error", message: "items (non-empty array) are required" },
    });
  }
  if (orderType === "dine_in" && !table_id) {
    return res.status(400).json({
      error: { code: "validation_error", message: "table_id is required for dine_in orders" },
    });
  }
  if (orderType === "delivery" && !delivery_address) {
    return res.status(400).json({
      error: { code: "validation_error", message: "delivery_address is required for delivery orders" },
    });
  }

  const customerRow = await resolveCustomer(req.restaurant_id, { customer_id, customer_phone });

  if (branch_id) {
    const branchCheck = await pool.query(
      "SELECT 1 FROM branches WHERE id = $1 AND restaurant_id = $2",
      [branch_id, req.restaurant_id]
    );
    if (branchCheck.rows.length === 0) {
      return res.status(400).json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
    }
  }

  // Idempotency: if a key is supplied and already recorded, return the existing order.
  if (idempotency_key) {
    const existing = await pool.query(
      `SELECT resource_id FROM idempotency_keys
        WHERE restaurant_id = $1 AND scope = 'orders.create' AND key = $2
          AND expires_at > now()`,
      [req.restaurant_id, idempotency_key]
    );
    if (existing.rows.length > 0 && existing.rows[0].resource_id) {
      const ord = await pool.query(
        `SELECT id, status, subtotal, discount_total, tax_amount, grand_total
           FROM orders WHERE id = $1 AND restaurant_id = $2`,
        [existing.rows[0].resource_id, req.restaurant_id]
      );
      if (ord.rows.length > 0) {
        const o = ord.rows[0];
        return res.status(200).json({
          order: {
            id: o.id,
            status: o.status,
            table_id,
            subtotal: o.subtotal,
            discount_total: o.discount_total,
            tax_amount: o.tax_amount,
            grand_total: o.grand_total,
          },
          message: "order already created (idempotent)",
        });
      }
    }
  }

  // start transaction: create order + order_items + update table status
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    let created;
    try {
      created = await insertOrderWithItems(client, {
        restaurantId: req.restaurant_id,
        userId: req.user.sub,
        table_id,
        orderType,
        customer_id,
        customerRow,
        delivery_address,
        delivery_fee,
        notes,
        items,
        branch_id,
      });
    } catch (err) {
      await client.query("ROLLBACK");
      if (err.status) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details || null } });
      }
      throw err;
    }

    const { order, orderId } = created;

    // Audit inside the transaction (uses the held client), so an action never
    // commits without its audit row and we do not hold a pool connection for a
    // second query after commit.
    try {
      await recordAudit(client, {
        restaurant_id: req.restaurant_id,
        user: req.user,
        action: "order.created",
        entity_type: "order",
        entity_id: orderId,
        details: { status: order.status, table_id: table_id || null, order_type: orderType },
      });
    } catch (e) {
      /* audit is best-effort here */
    }

    await client.query("COMMIT");
    client.release();

    // broadcast to kitchen WebSocket room (after commit so clients never see a
    // phantom order that failed to persist)
    try {
      const { fanout } = require("../ws/fanout");
      const room = `restaurant:${order.restaurant_id}`;
      const payload = {
        type: "order:new",
        orderId,
        status: "pending",
        restaurant_id: order.restaurant_id,
      };
      fanout.publish(room, payload);
    } catch (e) {
      // WebSocket broadcast is optional (not available in tests); ignore.
    }

    // Record idempotency key (if supplied) so replays return the same order.
    if (idempotency_key) {
      try {
        await pool.query(
          `INSERT INTO idempotency_keys
             (restaurant_id, scope, key, request_hash, response_status, response_body, resource_id, expires_at)
           VALUES ($1, 'orders.create', $2, $3, 201, $4, $5, now() + interval '24 hours')
           ON CONFLICT (restaurant_id, scope, key) DO NOTHING`,
          [
            req.restaurant_id,
            idempotency_key,
            crypto.createHash("sha256").update(JSON.stringify(req.body)).digest("hex"),
            JSON.stringify({
              order: {
                id: order.id,
                status: order.status,
                table_id,
                subtotal: order.subtotal,
                discount_total: order.discount_total,
                tax_amount: order.tax_amount,
                grand_total: order.grand_total,
              },
            }),
            orderId,
          ]
        );
      } catch (e) {
        // Idempotency recording is best-effort; do not fail the request.
      }
    }

    res.status(201).json({
      order: {
        id: order.id,
        status: order.status,
        order_type: orderType,
        table_id: table_id || null,
        customer_id: customer_id || null,
        subtotal: order.subtotal,
        discount_total: order.discount_total,
        tax_amount: order.tax_amount,
        grand_total: order.grand_total,
      },
      message: "order created",
    });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

// order_status_log.source has a fixed CHECK list. A client label outside that
// list (kds_recall) made the whole status update fail, so map it to a known
// source before the insert.
const LOG_SOURCES = ["pos", "kds", "kds_recall", "driver", "system", "offline_sync"];
function normalizeLogSource(source) {
  const value = source ? String(source).trim() : "pos";
  if (LOG_SOURCES.includes(value)) return value;
  if (value.startsWith("kds")) return "kds";
  return "pos";
}

// PATCH /api/orders/:id/status - Change order status
async function changeOrderStatus(req, res) {
  const { id } = req.params;
  const { status, source, reason, reason_code, scope, item_ids, idempotency_key } = req.body || {};
  const expectedVersion =
    req.body && (req.body.version != null || req.body.expected_version != null)
      ? Number(req.body.version != null ? req.body.version : req.body.expected_version)
      : null;
  const logSource = normalizeLogSource(source);
  const recallRequested = status === "preparing" && logSource === "kds_recall";
  const note = typeof reason === "string" && reason.trim() ? reason.trim().slice(0, 300) : null;
  const idempotencyKey = idempotency_key || req.get("Idempotency-Key") || null;

  // Recall scope: the whole ticket (default, the old request shape) or only the
  // chosen lines. A line recall needs a reason so the report says why food went
  // back to the kitchen.
  const recallScope = scope === "items" ? "items" : "order";
  const recallItemIds = Array.isArray(item_ids)
    ? item_ids.filter((v) => typeof v === "string" && UUID_RE.test(v.trim()))
    : [];
  const recallReasonCode =
    typeof reason_code === "string" && reason_code.trim() ? reason_code.trim() : null;

  if (!status) {
    return res.status(400).json({
      error: { code: "validation_error", message: "status is required" },
    });
  }
  if (recallRequested && recallScope === "items" && recallItemIds.length === 0) {
    return res.status(400).json({
      error: { code: "item_ids_required", message: "choose at least one line to recall" },
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Idempotency replay: a retried status update returns the current state
    // instead of failing or running twice. A reused key with a different order
    // or payload is a conflict, not a replay.
    if (idempotencyKey) {
      const requestHash = crypto
        .createHash("sha256")
        .update(JSON.stringify(req.body || {}))
        .digest("hex");
      const existing = await client.query(
        `SELECT resource_id, request_hash FROM idempotency_keys
          WHERE restaurant_id = $1 AND scope = 'orders.status' AND key = $2
            AND expires_at > now()`,
        [req.restaurant_id, idempotencyKey]
      );
      if (existing.rows.length > 0) {
        const row = existing.rows[0];
        if (row.resource_id !== id || row.request_hash !== requestHash) {
          await client.query("ROLLBACK");
          return res.status(409).json({
            error: { code: "idempotency_conflict", message: "idempotency key reused with a different request" },
          });
        }
        await client.query("ROLLBACK");
        const current = await client.query(
          `SELECT id, status, subtotal, discount_total, tax_amount, grand_total, payment_status, version
             FROM orders WHERE id = $1 AND restaurant_id = $2`,
          [id, req.restaurant_id]
        );
        const o = current.rows[0] || {};
        return res.status(200).json({
          order: {
            id: o.id,
            status: o.status,
            version: Number(o.version || 1),
            subtotal: o.subtotal,
            discount_total: o.discount_total,
            tax_amount: o.tax_amount,
            grand_total: o.grand_total,
            payment_status: o.payment_status,
          },
          message: "order status already updated (idempotent)",
        });
      }
    }

    // fetch current status for transition check + log
    const beforeResult = await client.query(
      "SELECT status, restaurant_id, payment_status, version, locked_by, locked_at, shift_id FROM orders WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
      [id, req.restaurant_id]
    );
    if (beforeResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        error: { code: "not_found", message: "order not found" },
      });
    }
    const fromStatus = beforeResult.rows[0].status;
    const restaurantId = beforeResult.rows[0].restaurant_id;
    const paymentStatus = beforeResult.rows[0].payment_status;
    const orderShiftId = beforeResult.rows[0].shift_id;
    const currentVersion = Number(beforeResult.rows[0].version || 1);
    const lockedBy = beforeResult.rows[0].locked_by;
    const lockedAt = beforeResult.rows[0].locked_at;
    const lockActive =
      lockedBy &&
      lockedAt &&
      Date.now() - new Date(lockedAt).getTime() < LOCK_TTL_MS;
    if (lockActive && lockedBy !== req.user.sub && req.user.role !== "admin" && req.user.role !== "manager") {
      await client.query("ROLLBACK");
      return res.status(409).json({
        error: { code: "order_locked", message: "order is locked by another user" },
      });
    }
    if (expectedVersion != null && expectedVersion !== currentVersion) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        error: { code: "version_conflict", message: "order was changed by another user" },
      });
    }

    // Recall from the kitchen screen: only an unpaid ready/served ticket goes
    // back to preparing. Each refusal returns its own code so the screen can
    // tell the user why.
    let recallReason = null;
    if (recallRequested) {
      const rejectRecall = async (code, message, httpStatus = 409) => {
        await client.query("ROLLBACK");
        return res.status(httpStatus).json({ error: { code, message } });
      };
      if (fromStatus === "paid" || paymentStatus === "paid") {
        return rejectRecall("order_paid", "a paid order cannot be recalled");
      }
      if (fromStatus === "cancelled") {
        return rejectRecall("order_cancelled", "a cancelled order cannot be recalled");
      }
      if (fromStatus !== "ready" && fromStatus !== "served") {
        return rejectRecall("order_not_recallable", `cannot recall an order in "${fromStatus}"`);
      }
      if (paymentStatus && paymentStatus !== "unpaid") {
        return rejectRecall("order_has_payment", "an order with a partial payment cannot be recalled");
      }

      // The reason must be one this restaurant lists for recall. A reason that
      // needs a manager stays manager-only, like it does for a cancellation.
      if (recallReasonCode) {
        const reasonRow = await client.query(
          `SELECT code, requires_manager FROM cancel_reasons
            WHERE restaurant_id = $1 AND lower(code) = lower($2) AND is_active
              AND usage IN ('recall', 'both')`,
          [restaurantId, recallReasonCode]
        );
        if (reasonRow.rows.length === 0) {
          return rejectRecall("invalid_reason_code", "unknown recall reason", 400);
        }
        const role = req.user && req.user.role;
        if (reasonRow.rows[0].requires_manager && role !== "admin" && role !== "manager") {
          return rejectRecall("manager_required", "this reason needs a manager", 403);
        }
        recallReason = reasonRow.rows[0].code;
      }
      // A recall always says why, whole ticket or chosen lines, so the logs
      // and the reports can tell a recall from a normal start.
      if (!recallReason) {
        return rejectRecall("reason_required", "a recall needs a reason", 400);
      }
    }

    const transitions = {
      pending: ["confirmed", "cancelled"],
      confirmed: ["preparing", "cancelled"],
      preparing: ["ready", "cancelled"],
      ready: ["served", "out_for_delivery", "cancelled", "preparing"],
      served: ["paid", "cancelled", "preparing"],
      out_for_delivery: ["delivered", "cancelled"],
      delivered: ["paid", "cancelled"],
      paid: [],
      cancelled: [],
    };
    // A repeated request for the same status is a no-op, not an error: this is
    // what makes a retried status update safe on a flaky connection.
    if (status !== fromStatus && !(transitions[fromStatus] || []).includes(status)) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        error: { code: "validation_error", message: `cannot transition from "${fromStatus}" to "${status}"` },
      });
    }

    // Opening checklist gate: an order cannot be confirmed until the cashier
    // has completed the opening checklist for the shift it belongs to.
    if (status === "confirmed" && fromStatus !== "confirmed" && orderShiftId) {
      const gate = await openingGate(client, req.restaurant_id, orderShiftId);
      if (!gate.ok) {
        await client.query("ROLLBACK");
        return res.status(409).json({
          error: {
            code: "checklist_incomplete",
            message: "complete the opening checklist first",
            missing_items: gate.missing,
          },
        });
      }
    }

    // What happens to the stock of the lines this cancel closes. It is decided
    // here so a refused request writes nothing at all.
    let cancelDisposition = null;
    if (status === "cancelled" && fromStatus !== "cancelled") {
      const requested = CANCEL_DISPOSITIONS.includes(req.body && req.body.disposition)
        ? req.body.disposition
        : null;
      if (paymentStatus === "paid") {
        // A paid bill goes through the refund path; its stock stays as it is.
        cancelDisposition = "keep";
      } else if (!(await orderStockDeducted(client, restaurantId, id))) {
        // Nothing is out of stock yet, so any choice is safe.
        cancelDisposition = requested || "keep";
      } else if (requested === "return" || requested === "waste") {
        cancelDisposition = requested;
      } else if (logSource === "system") {
        // An automatic caller has nobody to ask; it says keep explicitly.
        cancelDisposition = "keep";
      } else {
        await client.query("ROLLBACK");
        return dispositionRequired(res);
      }
    }

    // update order status
    const orderResult = await client.query(
      "UPDATE orders SET status = $1, updated_at = now() WHERE id = $2 AND restaurant_id = $3 RETURNING *",
      [status, id, req.restaurant_id]
    );

    if (orderResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        error: { code: "not_found", message: "order not found" },
      });
    }

    const order = orderResult.rows[0];

    // write to order_status_log (append-only)
    if (fromStatus !== status) {
      await client.query(
        `INSERT INTO order_status_log
           (restaurant_id, order_id, from_status, to_status, changed_by, role_at_time, source, note, reason_code)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [restaurantId, id, fromStatus, status, req.user ? req.user.sub : null, req.user ? req.user.role : null, logSource, note, recallReason]
      );

      // Audit trail for sensitive kitchen actions (recall + status changes).
      await recordAudit(client, {
        restaurant_id: restaurantId,
        user: req.user,
        action: recallRequested ? "order.recalled" : "order.status_changed",
        entity_type: "order",
        entity_id: id,
        details: {
          from_status: fromStatus,
          to_status: status,
          source: logSource,
          reason: note,
          reason_code: recallReason,
          scope: recallRequested ? recallScope : undefined,
          item_ids: recallRequested && recallScope === "items" ? recallItemIds : undefined,
        },
      });
    }

    // A recall sends the chosen lines back to preparing, so the card shows what
    // still needs remaking. A whole recall resets every open line; a partial
    // recall touches only the chosen ids and leaves the rest as they are.
    let recalledLines = 0;
    if (recallRequested) {
      const lines = await client.query(
        `SELECT id, status FROM order_items
          WHERE order_id = $1 AND restaurant_id = $2
            AND status IN ('ready', 'served')
            AND ($3::uuid[] IS NULL OR id = ANY($3::uuid[]))
          FOR UPDATE`,
        [id, restaurantId, recallScope === "items" ? recallItemIds : null]
      );
      for (const line of lines.rows) {
        if (!(ITEM_TRANSITIONS[line.status] || []).includes("preparing")) continue;
        await lineStatusUpdate(client, line.id, "preparing", req.restaurant_id);
        await insertItemStatusLog(client, {
          restaurantId,
          orderId: id,
          itemId: line.id,
          fromStatus: line.status,
          toStatus: "preparing",
          user: req.user,
          source: logSource,
          note,
          reasonCode: recallReason,
        });
        recalledLines += 1;
      }
      if (recalledLines > 0) {
        await recordAudit(client, {
          restaurant_id: restaurantId,
          user: req.user,
          action: "order.items_recalled",
          entity_type: "order",
          entity_id: id,
          details: { lines: recalledLines, scope: recallScope, reason_code: recallReason },
        });
      }
    }

    // if status -> confirmed, recalc totals (broadcast happens after commit)
    if (status === "confirmed") {
      await recalculateOrderTotals(id, client);
    }

    // Cancelling the order also closes every line that is still open, with the
    // reason and the stock choice the caller sent. A line cancelled on its own
    // (cancelOrderItem) keeps cancel_scope = 'item', so the two stay apart.
    if (status === "cancelled" && fromStatus !== "cancelled") {
      const disposition = cancelDisposition;
      const openLines = await client.query(
        `SELECT id, status, qty FROM order_items
          WHERE order_id = $1 AND restaurant_id = $2 AND status <> 'cancelled'
          FOR UPDATE`,
        [id, restaurantId]
      );
      for (const line of openLines.rows) {
        if (disposition !== "keep") {
          await client.query("SELECT cancel_order_item_inventory($1, $2, $3, $4)", [
            restaurantId,
            line.id,
            line.qty,
            disposition,
          ]);
        }
        await client.query(
          `UPDATE order_items
              SET status = 'cancelled', cancelled_at = now(), cancelled_by = $2,
                  cancel_reason = $3, cancel_scope = 'order'
            WHERE id = $1 AND restaurant_id = $4`,
          [line.id, req.user ? req.user.sub : null, note, req.restaurant_id]
        );
        await client.query(
          `INSERT INTO order_item_status_log
             (restaurant_id, order_id, order_item_id, from_status, to_status,
              changed_by, role_at_time, source, note)
           VALUES ($1, $2, $3, $4, 'cancelled', $5, $6, $7, $8)`,
          [
            restaurantId,
            id,
            line.id,
            line.status,
            req.user ? req.user.sub : null,
            req.user ? req.user.role : null,
            logSource,
            note,
          ]
        );
      }
      if (openLines.rows.length > 0) {
        await recordAudit(client, {
          restaurant_id: restaurantId,
          user: req.user,
          action: "order.items_cancelled",
          entity_type: "order",
          entity_id: id,
          details: { lines: openLines.rows.length, disposition },
        });
        if (openLines.rows.length > 0) {
          await enqueueKitchenTickets(client, {
            restaurantId,
            orderId: id,
            orderItemIds: openLines.rows.map((l) => l.id),
            isCancellation: true,
          });
        }
      }
    }

    // if status -> paid, mark table as free
    if (status === "paid") {
      // table will be freed when shift closes; we just note it
    }

    // Record the idempotency key before commit so a crash cannot leave a
    // completed update without its key.
    if (idempotencyKey) {
      const requestHash = crypto
        .createHash("sha256")
        .update(JSON.stringify(req.body || {}))
        .digest("hex");
      await client.query(
        `INSERT INTO idempotency_keys
           (restaurant_id, scope, key, request_hash, response_status, response_body, resource_id, expires_at)
         VALUES ($1, 'orders.status', $2, $3, 200, $4, $5, now() + interval '24 hours')
         ON CONFLICT (restaurant_id, scope, key) DO NOTHING`,
        [
          restaurantId,
          idempotencyKey,
          requestHash,
          JSON.stringify({ order: { id, status } }),
          id,
        ]
      );
    }

    await client.query("COMMIT");

    if (status === "confirmed") {
      (async () => {
        try {
          let branchId = order.branch_id;
          if (!branchId) {
            const def = await pool.query("SELECT inventory_default_branch_id($1) AS id", [restaurantId]);
            branchId = def.rows[0] ? def.rows[0].id : null;
          }
          const usedRes = await pool.query(
            `WITH RECURSIVE req AS (
               SELECT oi.menu_item_id AS node,
                      u.inventory_item_id,
                      u.sub_menu_item_id,
                      u.qty_per_unit * oi.qty AS qty,
                      ARRAY[oi.menu_item_id] AS path
                 FROM order_items oi
                 JOIN inventory_usage u
                   ON u.menu_item_id = oi.menu_item_id
                  AND u.restaurant_id = $1
                WHERE oi.order_id = $2
                  AND oi.status <> 'cancelled'
               UNION ALL
               SELECT u.menu_item_id,
                      u.inventory_item_id,
                      u.sub_menu_item_id,
                      req.qty * u.qty_per_unit,
                      req.path || u.menu_item_id
                 FROM req
                 JOIN inventory_usage u
                   ON u.menu_item_id = req.sub_menu_item_id
                  AND u.restaurant_id = $1
                WHERE req.sub_menu_item_id IS NOT NULL
                  AND NOT (u.menu_item_id = ANY(req.path))
             )
             SELECT inventory_item_id, SUM(qty) AS qty
               FROM req
              WHERE inventory_item_id IS NOT NULL
              GROUP BY inventory_item_id`,
            [restaurantId, id]
          );
          const alerts = [];
          for (const row of usedRes.rows) {
            const stockRes = await pool.query(
              `SELECT quantity, min_quantity FROM inventory_stock
                WHERE inventory_item_id = $1 AND branch_id = $2 AND restaurant_id = $3`,
              [row.inventory_item_id, branchId, restaurantId]
            );
            const stock = stockRes.rows[0];
            if (!stock) continue;
            if (Number(stock.quantity) > Number(stock.min_quantity)) continue;
            const itemRes = await pool.query(
              "SELECT name, unit FROM inventory_items WHERE id = $1 AND restaurant_id = $2",
              [row.inventory_item_id, restaurantId]
            );
            const item = itemRes.rows[0] || {};
            alerts.push({
              id: row.inventory_item_id,
              name: item.name,
              unit: item.unit,
              current_stock: Number(stock.quantity),
              minimum_stock: Number(stock.min_quantity),
              branch_id: branchId,
            });
          }
          if (alerts.length) notifyLowStock(restaurantId, alerts).catch(() => {});
        } catch (e) {
          /* best-effort */
        }
      })();
    }

    if (status === "paid" || status === "served") {
      accrueLoyaltyForOrder(restaurantId, id).catch(() => {});
    }

    // A finished or cancelled ticket no longer needs a lock.
    if (status === "paid" || status === "cancelled") {
      await pool.query("UPDATE orders SET locked_by = NULL, locked_at = NULL WHERE id = $1 AND restaurant_id = $2", [id, restaurantId]);
    }

    // Broadcast status changes (including KDS recall) so kitchen screens refresh.
    // All broadcasts happen AFTER commit so clients never see a phantom order.
    try {
      const { fanout } = require("../ws/fanout");
      const room = `restaurant:${order.restaurant_id}`;
      if (status === "confirmed") {
        fanout.publish(room, {
          type: "order:confirmed",
          orderId: id,
          status,
          restaurant_id: order.restaurant_id,
        });
      }
      if (recallRequested) {
        fanout.publish(room, {
          type: "order:recalled",
          orderId: id,
          status,
          reason: note,
          scope: recallScope,
          item_ids: recallScope === "items" ? recallItemIds : null,
          recalled_lines: recalledLines,
          restaurant_id: order.restaurant_id,
        });
      }
      fanout.publish(room, {
        type: "order:status",
        orderId: id,
        status,
        restaurant_id: order.restaurant_id,
      });
      if (status === "paid" || status === "cancelled") {
        fanout.publish(room, {
          type: "order:unlocked",
          orderId: id,
          restaurant_id: order.restaurant_id,
        });
      }
    } catch (e) {
      // WebSocket broadcast is optional; ignore.
    }

    // An aggregated order tells its partner the new status. The push row is
    // queued after commit; a partner outage never fails the status change.
    require("./aggregators")
      .queueStatusPush(id, status)
      .catch(() => {});

    res.json({
      order: {
        id: order.id,
        status: order.status,
        version: Number(order.version || currentVersion + 1),
        subtotal: order.subtotal,
        discount_total: order.discount_total,
        tax_amount: order.tax_amount,
        grand_total: order.grand_total,
      },
      recall_scope: recallRequested ? recallScope : null,
      recalled_items: recallRequested ? recalledLines : undefined,
      message: `order status updated to ${status}`,
    });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

// ---- per-item readiness ----------------------------------------------------

// A line moves forward on its own: the bar can finish its drinks while the
// kitchen still cooks. The order status stays as it is; the screen derives
// readiness from these per-line states.
const ITEM_TRANSITIONS = {
  pending: ["preparing", "ready"],
  preparing: ["ready"],
  ready: ["served", "preparing"],
  served: ["preparing"],
  cancelled: [],
};

// One row per unit and status, so a screen shows "2 of 3 ready" without
// counting lines in every template.
function summarizeUnits(items) {
  const byUnit = new Map();
  for (const it of items) {
    const key = it.production_unit_id || `legacy:${it.station || "kitchen"}`;
    if (!byUnit.has(key)) {
      byUnit.set(key, {
        unit_id: it.production_unit_id || null,
        name: it.production_unit_name || null,
        name_en: it.production_unit_name_en || null,
        station: it.station || "kitchen",
        total: 0,
        pending: 0,
        preparing: 0,
        ready: 0,
        served: 0,
        cancelled: 0,
      });
    }
    const unit = byUnit.get(key);
    unit.total += 1;
    if (Object.prototype.hasOwnProperty.call(unit, it.status)) unit[it.status] += 1;
  }
  return Array.from(byUnit.values()).map((unit) => ({
    ...unit,
    open: unit.total - unit.served - unit.cancelled,
    all_ready: unit.pending === 0 && unit.preparing === 0 && unit.ready > 0,
  }));
}

async function lockedOrderRow(client, orderId, restaurantId) {
  const r = await client.query(
    "SELECT id, status, payment_status FROM orders WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
    [orderId, restaurantId]
  );
  return r.rows[0] || null;
}

async function lockedItemRow(client, orderId, restaurantId, itemId) {
  const r = await client.query(
    `SELECT id, order_id, status, qty, production_unit_id
       FROM order_items
      WHERE id = $1 AND order_id = $2 AND restaurant_id = $3
      FOR UPDATE`,
    [itemId, orderId, restaurantId]
  );
  return r.rows[0] || null;
}

// Shared guard: a cancelled order or a paid bill never changes lines any more.
function lineChangeBlocked(res, order) {
  if (order.status === "cancelled") {
    res.status(409).json({ error: { code: "order_cancelled", message: "the order is cancelled" } });
    return true;
  }
  if (order.payment_status === "paid") {
    res.status(409).json({ error: { code: "order_paid", message: "a paid order cannot change its lines" } });
    return true;
  }
  return false;
}

function lineStatusUpdate(client, lineId, status, restaurantId) {
  return client.query(
    `UPDATE order_items
        SET status = $2,
            preparing_at = CASE WHEN $2 = 'preparing' THEN now() ELSE preparing_at END,
            ready_at = CASE WHEN $2 = 'ready' THEN now()
                            WHEN $2 = 'preparing' THEN NULL
                            ELSE ready_at END,
            -- Prep time is fixed when the line turns ready, and cleared if it
            -- goes back to the kitchen.
            prep_seconds = CASE WHEN $2 = 'ready' THEN
                                 GREATEST(0, FLOOR(EXTRACT(EPOCH FROM
                                   (now() - COALESCE(preparing_at, created_at))))::int)
                            WHEN $2 = 'preparing' THEN NULL
                            ELSE prep_seconds END,
            served_at = CASE WHEN $2 = 'served' THEN now()
                             WHEN $2 IN ('preparing', 'ready') THEN NULL
                             ELSE served_at END
      WHERE id = $1 AND restaurant_id = $3
      RETURNING id, status, preparing_at, ready_at, prep_seconds, served_at`,
    [lineId, status, restaurantId]
  );
}

function insertItemStatusLog(client, { restaurantId, orderId, itemId, fromStatus, toStatus, user, source, note, reasonCode = null }) {
  return client.query(
    `INSERT INTO order_item_status_log
       (restaurant_id, order_id, order_item_id, from_status, to_status,
        changed_by, role_at_time, source, note, reason_code)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      restaurantId,
      orderId,
      itemId,
      fromStatus,
      toStatus,
      user ? user.sub : null,
      user ? user.role : null,
      source,
      note,
      reasonCode,
    ]
  );
}

function broadcastLineChange(restaurantId, payload) {
  try {
    const { fanout } = require("../ws/fanout");
    fanout.publish(`restaurant:${restaurantId}`, { ...payload, restaurant_id: restaurantId });
  } catch (e) {
    // WebSocket broadcast is optional; ignore.
  }
}

// PATCH /api/orders/:id/items/:itemId/status
async function changeItemStatus(req, res) {
  const orderId = String(req.params.id);
  const itemId = String(req.params.itemId);
  if (!UUID_RE.test(orderId) || !UUID_RE.test(itemId)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid order or item id" } });
  }
  const { status, source, reason } = req.body || {};
  const logSource = normalizeLogSource(source);
  const note = typeof reason === "string" && reason.trim() ? reason.trim().slice(0, 300) : null;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const order = await lockedOrderRow(client, orderId, req.restaurant_id);
    if (!order) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
    }
    if (lineChangeBlocked(res, order)) {
      await client.query("ROLLBACK");
      return;
    }
    const line = await lockedItemRow(client, orderId, req.restaurant_id, itemId);
    if (!line) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order line not found" } });
    }
    if (line.status === status) {
      await client.query("ROLLBACK");
      return res.json({ item: { id: line.id, status: line.status }, message: "item status unchanged" });
    }
    if (!(ITEM_TRANSITIONS[line.status] || []).includes(status)) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        error: { code: "validation_error", message: `cannot move a line from "${line.status}" to "${status}"` },
      });
    }

    const updated = await lineStatusUpdate(client, line.id, status, req.restaurant_id);
    await insertItemStatusLog(client, {
      restaurantId: req.restaurant_id,
      orderId,
      itemId: line.id,
      fromStatus: line.status,
      toStatus: status,
      user: req.user,
      source: logSource,
      note,
    });
    await recordAudit(client, {
      restaurant_id: req.restaurant_id,
      user: req.user,
      action: "order_item.status_changed",
      entity_type: "order_item",
      entity_id: line.id,
      details: { order_id: orderId, from_status: line.status, to_status: status, source: logSource, reason: note },
    });
    await client.query("COMMIT");

    broadcastLineChange(req.restaurant_id, {
      type: logSource === "kds_recall" ? "order:item_recalled" : "order:item_status",
      orderId,
      itemId: line.id,
      status,
      production_unit_id: line.production_unit_id || null,
    });
    res.json({ item: updated.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

// PATCH /api/orders/:id/items/status — move many lines at once ("all ready").
async function changeItemsStatus(req, res) {
  const orderId = String(req.params.id);
  if (!UUID_RE.test(orderId)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid order id" } });
  }
  const { status, item_ids, production_unit_id, source, reason } = req.body || {};
  if (!item_ids && !production_unit_id) {
    return res.status(400).json({
      error: { code: "validation_error", message: "item_ids or production_unit_id is required" },
    });
  }
  const logSource = normalizeLogSource(source);
  const note = typeof reason === "string" && reason.trim() ? reason.trim().slice(0, 300) : null;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const order = await lockedOrderRow(client, orderId, req.restaurant_id);
    if (!order) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
    }
    if (lineChangeBlocked(res, order)) {
      await client.query("ROLLBACK");
      return;
    }
    const lines = await client.query(
      `SELECT id, status, production_unit_id
         FROM order_items
        WHERE order_id = $1 AND restaurant_id = $2 AND status <> 'cancelled'
          AND ($3::uuid[] IS NULL OR id = ANY($3::uuid[]))
          AND ($4::uuid IS NULL OR production_unit_id = $4)
        FOR UPDATE`,
      [orderId, req.restaurant_id, item_ids || null, production_unit_id || null]
    );

    const moved = [];
    for (const line of lines.rows) {
      if (line.status === status) continue;
      if (!(ITEM_TRANSITIONS[line.status] || []).includes(status)) continue;
      await lineStatusUpdate(client, line.id, status, req.restaurant_id);
      await insertItemStatusLog(client, {
        restaurantId: req.restaurant_id,
        orderId,
        itemId: line.id,
        fromStatus: line.status,
        toStatus: status,
        user: req.user,
        source: logSource,
        note,
      });
      moved.push(line.id);
    }

    if (moved.length > 0) {
      await recordAudit(client, {
        restaurant_id: req.restaurant_id,
        user: req.user,
        action: "order.items_status_changed",
        entity_type: "order",
        entity_id: orderId,
        details: { items: moved.length, to_status: status, source: logSource },
      });
    }
    await client.query("COMMIT");

    if (moved.length > 0) {
      broadcastLineChange(req.restaurant_id, {
        type: "order:items_status",
        orderId,
        itemIds: moved,
        status,
        production_unit_id: production_unit_id || null,
      });
    }
    res.json({ updated: moved.length, status });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

// POST /api/orders/:id/items/:itemId/cancel — cancel one line, with the stock
// choice: keep (no movement), return (all or part goes back), waste (all).
async function cancelOrderItem(req, res) {
  const orderId = String(req.params.id);
  const itemId = String(req.params.itemId);
  if (!UUID_RE.test(orderId) || !UUID_RE.test(itemId)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid order or item id" } });
  }
  const { reason, reason_code, disposition, returned_qty } = req.body || {};
  const requestedMode = CANCEL_DISPOSITIONS.includes(disposition) ? disposition : null;
  const note = typeof reason === "string" && reason.trim() ? reason.trim().slice(0, 300) : null;
  const reasonCode = typeof reason_code === "string" && reason_code.trim() ? reason_code.trim() : null;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const order = await lockedOrderRow(client, orderId, req.restaurant_id);
    if (!order) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
    }
    if (lineChangeBlocked(res, order)) {
      await client.query("ROLLBACK");
      return;
    }
    const line = await lockedItemRow(client, orderId, req.restaurant_id, itemId);
    if (!line) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order line not found" } });
    }
    if (line.status === "cancelled") {
      await client.query("ROLLBACK");
      return res.json({ item: { id: line.id, status: "cancelled" }, message: "item already cancelled" });
    }

    // A reason code must be one of this restaurant's active reasons. One that
    // needs a manager is refused for every other role.
    if (reasonCode) {
      const reasonRow = await client.query(
        "SELECT code, requires_manager FROM cancel_reasons WHERE restaurant_id = $1 AND lower(code) = lower($2) AND is_active",
        [req.restaurant_id, reasonCode]
      );
      if (reasonRow.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: { code: "invalid_reason_code", message: "unknown cancel reason" },
        });
      }
      const role = req.user && req.user.role;
      if (reasonRow.rows[0].requires_manager && role !== "admin" && role !== "manager") {
        await client.query("ROLLBACK");
        return res.status(403).json({
          error: { code: "manager_required", message: "this reason needs a manager" },
        });
      }
    }

    // After confirmation the materials are out of stock: the caller must say
    // whether they go back or are thrown away. Before confirmation keep is
    // still valid, and an absent choice means keep.
    let mode = requestedMode;
    if (await orderStockDeducted(client, req.restaurant_id, orderId)) {
      if (mode !== "return" && mode !== "waste") {
        await client.query("ROLLBACK");
        return dispositionRequired(res);
      }
    } else if (!mode) {
      mode = "keep";
    }

    const returnedQty = mode === "waste" ? 0 : returned_qty == null ? Number(line.qty) : Number(returned_qty);
    if (!Number.isFinite(returnedQty) || returnedQty < 0 || returnedQty > Number(line.qty)) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        error: { code: "validation_error", message: "returned_qty must be between 0 and the line quantity" },
      });
    }

    await client.query(
      `UPDATE order_items
          SET status = 'cancelled', cancelled_at = now(), cancelled_by = $2,
              cancel_reason = $3, cancel_reason_code = $4, cancel_scope = 'item'
        WHERE id = $1 AND restaurant_id = $5`,
      [line.id, req.user ? req.user.sub : null, note, reasonCode, req.restaurant_id]
    );
    await insertItemStatusLog(client, {
      restaurantId: req.restaurant_id,
      orderId,
      itemId: line.id,
      fromStatus: line.status,
      toStatus: "cancelled",
      user: req.user,
      source: normalizeLogSource(req.body && req.body.source),
      note,
    });
    if (mode !== "keep") {
      await client.query("SELECT cancel_order_item_inventory($1, $2, $3, $4)", [
        req.restaurant_id,
        line.id,
        returnedQty,
        mode,
      ]);
    }
    await recordAudit(client, {
      restaurant_id: req.restaurant_id,
      user: req.user,
      action: "order_item.cancelled",
      entity_type: "order_item",
      entity_id: line.id,
      details: { order_id: orderId, disposition: mode, returned_qty: returnedQty, reason: note },
    });
    await enqueueKitchenTickets(client, {
      restaurantId: req.restaurant_id,
      orderId,
      orderItemIds: [line.id],
      isCancellation: true,
    });

    const totals = await client.query(
      "SELECT subtotal, discount_total, tax_amount, grand_total FROM orders WHERE id = $1 AND restaurant_id = $2",
      [orderId, req.restaurant_id]
    );
    await client.query("COMMIT");

    broadcastLineChange(req.restaurant_id, {
      type: "order:item_cancelled",
      orderId,
      itemId: line.id,
      production_unit_id: line.production_unit_id || null,
      disposition: mode,
    });
    res.json({
      item: { id: line.id, status: "cancelled", cancel_reason: note, cancel_scope: "item" },
      order: totals.rows[0] || null,
    });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

// GET /api/orders/:id/status-history - Get order status history
async function getOrderStatusHistory(req, res) {
  const { id } = req.params;

  const result = await pool.query(
    `SELECT l.id, l.from_status, l.to_status, l.changed_by, l.source, l.note, l.created_at
       FROM order_status_log l
       JOIN orders o ON o.id = l.order_id
      WHERE l.order_id = $1 AND o.restaurant_id = $2
      ORDER BY l.created_at DESC`,
    [id, req.restaurant_id]
  );

  res.json({
    order_id: id,
    history: result.rows.map((r) => ({
      id: r.id,
      from_status: r.from_status,
      to_status: r.to_status,
      changed_by: r.changed_by,
      source: r.source,
      note: r.note,
      changed_at: r.created_at,
    })),
  });
}

// GET /api/orders - List recent orders (with items) for the restaurant
async function listOrders(req, res) {
  const restaurantId = req.restaurant_id;
  try {
    const limitRaw = req.query.limit;
    const offsetRaw = req.query.offset;
    let limit = 50;
    let offset = 0;
    if (limitRaw != null && limitRaw !== "") {
      const n = parseInt(limitRaw, 10);
      if (Number.isFinite(n) && n > 0) limit = Math.min(n, 200);
    }
    if (offsetRaw != null && offsetRaw !== "") {
      const n = parseInt(offsetRaw, 10);
      if (Number.isFinite(n) && n >= 0) offset = n;
    }

    // The till asks for one table's orders to load an unpaid ticket.
    const tableFilter = req.query.table_id ? String(req.query.table_id) : null;
    if (tableFilter && !UUID_RE.test(tableFilter)) {
      return res.status(400).json({
        error: { code: "validation_error", message: "invalid table_id" },
      });
    }

    // The till also asks for the orders still waiting for payment, so a
    // takeaway or delivery ticket stays reachable after it goes to the kitchen.
    const unpaid = req.query.unpaid === "1";

    // Reconnect replay: only orders changed since this timestamp.
    const sinceRaw = req.query.since ? String(req.query.since) : null;
    let sinceDate = null;
    if (sinceRaw) {
      const parsed = new Date(sinceRaw);
      if (Number.isNaN(parsed.getTime())) {
        return res.status(400).json({ error: { code: "validation_error", message: "invalid since" } });
      }
      sinceDate = parsed.toISOString();
    }
    const allowedTypes = ["dine_in", "takeaway", "delivery"];
    const typeFilter = req.query.order_type
      ? String(req.query.order_type)
          .split(",")
          .map((value) => value.trim())
          .filter((value) => allowedTypes.includes(value))
      : [];

    // A kitchen or bar screen asks only for the orders that have lines for its unit.
    const unitFilter = req.query.unit ? String(req.query.unit) : null;
    if (unitFilter && !UUID_RE.test(unitFilter)) {
      return res.status(400).json({
        error: { code: "validation_error", message: "invalid unit" },
      });
    }

    const filters = [];
    const filterParams = [restaurantId];
    if (unitFilter) {
      filterParams.push(unitFilter);
      filters.push(
        `EXISTS (SELECT 1 FROM order_items ux WHERE ux.order_id = o.id AND ux.restaurant_id = o.restaurant_id AND ux.production_unit_id = $${filterParams.length})`
      );
    }
    if (tableFilter) {
      filterParams.push(tableFilter);
      filters.push(`o.table_id = $${filterParams.length}`);
    }
    if (unpaid) {
      filters.push("o.payment_status <> 'paid'");
      filters.push("o.status NOT IN ('cancelled', 'voided', 'refunded')");
    }
    if (typeFilter.length > 0) {
      filterParams.push(typeFilter);
      filters.push(`o.order_type = ANY($${filterParams.length}::text[])`);
    }
    if (sinceDate) {
      filterParams.push(sinceDate);
      filters.push(`o.updated_at >= $${filterParams.length}::timestamptz`);
    }
    const filterSql = filters.map((c) => ` AND ${c}`).join("");

    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS c FROM orders o WHERE o.restaurant_id = $1${filterSql}`,
      filterParams
    );
    const total = countResult.rows[0].c;

    const ordersResult = await pool.query(
      `SELECT o.id, o.order_number, o.order_type, o.status, o.payment_status, o.table_id,
              o.subtotal, o.discount_total, o.tax_amount, o.grand_total, o.created_at, o.updated_at, o.version,
              o.locked_by, o.locked_at, ls.name AS locked_by_name,
              t.table_number AS table_number
         FROM orders o
         LEFT JOIN staff ls ON ls.id = o.locked_by
         LEFT JOIN tables t ON t.id = o.table_id
        WHERE o.restaurant_id = $1${filterSql}
        ORDER BY created_at DESC
        LIMIT $${filterParams.length + 1} OFFSET $${filterParams.length + 2}`,
      [...filterParams, limit, offset]
    );
    const orders = ordersResult.rows;
    if (orders.length === 0) {
      return res.json({ orders: [] });
    }

    const ids = orders.map((o) => o.id);
    const itemsResult = await pool.query(
      `SELECT oi.id, oi.order_id, oi.menu_item_id, oi.name_snapshot, oi.qty, oi.unit_price, oi.line_total, oi.status,
              oi.preparing_at, oi.ready_at, oi.served_at, oi.cancelled_at,
              oi.prep_seconds,
              oi.cancel_reason, oi.cancel_reason_code, oi.cancel_scope,
              oi.notes,
              oi.production_unit_id, pu.name AS production_unit_name, pu.name_en AS production_unit_name_en,
              pu.kds_enabled AS production_unit_kds,
              COALESCE(pu.station_kind, c.station) AS station,
              mi.course, mi.course_sort,
              COALESCE((
                SELECT json_agg(oim.name_snapshot ORDER BY oim.created_at)
                  FROM order_item_modifiers oim
                 WHERE oim.order_item_id = oi.id
              ), '[]'::json) AS modifiers
         FROM order_items oi
         LEFT JOIN menu_items mi ON mi.id = oi.menu_item_id
         LEFT JOIN categories c ON c.id = mi.category_id
         LEFT JOIN production_units pu ON pu.id = oi.production_unit_id
        WHERE oi.order_id = ANY($1::uuid[]) AND oi.restaurant_id = $2
        ORDER BY oi.created_at`,
      [ids, restaurantId]
    );
    const itemsByOrder = new Map();
    for (const it of itemsResult.rows) {
      if (!itemsByOrder.has(it.order_id)) itemsByOrder.set(it.order_id, []);
      itemsByOrder.get(it.order_id).push({
        id: it.id,
        menu_item_id: it.menu_item_id || null,
        name: it.name_snapshot,
        quantity: Number(it.qty),
        unit_price: Number(it.unit_price),
        line_total: Number(it.line_total),
        status: it.status,
        prep_seconds: it.prep_seconds == null ? null : Number(it.prep_seconds),
        preparing_at: it.preparing_at || null,
        ready_at: it.ready_at || null,
        served_at: it.served_at || null,
        cancelled_at: it.cancelled_at || null,
        cancel_reason: it.cancel_reason || null,
        cancel_reason_code: it.cancel_reason_code || null,
        cancel_scope: it.cancel_scope || null,
        // The kitchen must see what the guest asked for, not only the item name:
        // the printed ticket already carried these, the screen did not.
        notes: it.notes || null,
        modifiers: Array.isArray(it.modifiers) ? it.modifiers : [],
        station: it.station || "kitchen",
        course: it.course || null,
        course_sort: it.course_sort || 0,
        production_unit_id: it.production_unit_id || null,
        production_unit_name: it.production_unit_name || null,
        production_unit_name_en: it.production_unit_name_en || null,
        // Units hidden from the KDS (the cashier's own items) stay out of its filter bar.
        kds_visible: it.production_unit_id ? it.production_unit_kds !== false : true,
      });
    }

    res.json({
      orders: orders.map((o) => ({
        id: o.id,
        order_number: o.order_number,
        order_type: o.order_type,
        status: o.status,
        payment_status: o.payment_status,
        table_id: o.table_id,
        table_number: o.table_number || null,
        subtotal: Number(o.subtotal),
        discount_total: Number(o.discount_total),
        tax_amount: Number(o.tax_amount),
        grand_total: Number(o.grand_total),
        created_at: o.created_at,
        updated_at: o.updated_at,
        version: Number(o.version || 1),
        locked_by: o.locked_by || null,
        locked_by_name: o.locked_by_name || null,
        locked_at: o.locked_at || null,
        items: itemsByOrder.get(o.id) || [],
        units: summarizeUnits(itemsByOrder.get(o.id) || []),
      })),
      total,
      limit,
      offset,
      server_time: new Date().toISOString(),
    });
  } catch (err) {
    handleError(res, err, req);
  }
}

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/u;

/**
 * POST /api/orders/:id/items - add lines to an unpaid, still-pending order.
 * Totals are recalculated by the database, so the stored order stays correct.
 */
async function addOrderItems(req, res) {
  const orderId = req.params.id;
  const items = req.body && req.body.items;
  if (!UUID_RE.test(orderId)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid order id" } });
  }
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({
      error: { code: "validation_error", message: "items (non-empty array) are required" },
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      `SELECT id, status, payment_status, branch_id FROM orders
        WHERE id = $1 AND restaurant_id = $2 FOR UPDATE`,
      [orderId, req.restaurant_id]
    );
    if (found.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
    }
    const order = found.rows[0];
    // Once the kitchen confirmed the order, its stock is already deducted and
    // a new line would not be. So only a pending order can take new items.
    if (order.payment_status === "paid" || order.status !== "pending") {
      await client.query("ROLLBACK");
      return res.status(409).json({
        error: {
          code: "order_not_open",
          message: "only a pending unpaid order can take new items",
        },
      });
    }

    const vat = await taxSettings(client, req.restaurant_id);
    const addedItemIds = [];
    for (const it of items) {
      const menuItemId = it && it.menu_item_id;
      const quantity = Number(it && it.quantity);
      if (!menuItemId || !UUID_RE.test(String(menuItemId)) || !Number.isFinite(quantity) || quantity <= 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: { code: "validation_error", message: "each item needs a menu_item_id and a positive quantity" },
        });
      }
      const menuCheck = await client.query(
        `SELECT mi.name, COALESCE(bp.price, mi.price) AS price, mi.is_available
           FROM menu_items mi
           LEFT JOIN menu_item_branch_prices bp
             ON bp.menu_item_id = mi.id AND bp.branch_id = $3 AND bp.restaurant_id = mi.restaurant_id
          WHERE mi.id = $1 AND mi.restaurant_id = $2`,
        [menuItemId, req.restaurant_id, order.branch_id]
      );
      if (menuCheck.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: { code: "validation_error", message: "invalid menu item for this restaurant", details: { menu_item_id: menuItemId } },
        });
      }
      if (menuCheck.rows[0].is_available === false) {
        await client.query("ROLLBACK");
        return res.status(409).json({
          error: {
            code: "item_unavailable",
            message: `${menuCheck.rows[0].name} is out of stock`,
          },
        });
      }

      // The server price is the truth; a stale till price cannot rewrite it.
      const chargedPrice = Number(menuCheck.rows[0].price);
      const lineGross = roundMoney(quantity * chargedPrice);
      const lineTax = computeLineTax({
        gross: lineGross,
        taxRate: vat.taxRate,
        taxMode: vat.taxMode,
      });
      const addedLine = await client.query(
        `INSERT INTO order_items (restaurant_id, order_id, menu_item_id, name_snapshot, unit_price, qty, line_total, line_discount, line_tax_rate, line_tax_amount, modifier_delta)
         VALUES ($7, $1, $2, $3, $4, $5, $6, 0, $8, $9, 0)
         RETURNING id`,
        [
          orderId,
          menuItemId,
          menuCheck.rows[0].name,
          chargedPrice,
          quantity,
          // line_total is the net amount, like the lines written at creation.
          lineTax.net,
          req.restaurant_id,
          lineTax.rate,
          lineTax.tax,
        ]
      );
      addedItemIds.push(addedLine.rows[0].id);
    }

    await recalculateOrderTotals(orderId, client);
    // Only the new lines go to the kitchen, marked as an addition.
    await enqueueKitchenTickets(client, {
      restaurantId: req.restaurant_id,
      orderId,
      orderItemIds: addedItemIds,
      isAddition: true,
    });
    const totals = await client.query(
      "SELECT subtotal, discount_total, tax_amount, grand_total FROM orders WHERE id = $1 AND restaurant_id = $2",
      [orderId, req.restaurant_id]
    );
    await client.query("COMMIT");

    const t = totals.rows[0];
    res.status(201).json({
      order: {
        id: orderId,
        status: order.status,
        subtotal: Number(t.subtotal),
        discount_total: Number(t.discount_total),
        tax_amount: Number(t.tax_amount),
        grand_total: Number(t.grand_total),
      },
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

/**
 * POST /api/orders/public - customer-facing order creation (no auth),
 * used by QR self-ordering. Resolves the restaurant from the table or body.
 */
async function createPublicOrder(req, res) {
  const z = require("zod");
  const orderItemSchema = z.object({
    menu_item_id: z.string().trim().regex(UUID_RE, "invalid menu_item_id"),
    quantity: z.number().int().positive(),
    unit_price: z.number().nonnegative().optional(),
  });
  const schema = z
    .object({
      restaurant_id: z.string().trim().regex(UUID_RE).optional(),
      table_id: z.string().trim().regex(UUID_RE).optional(),
      order_type: z.enum(["dine_in", "takeaway"]).optional(),
      items: z.array(orderItemSchema).min(1, "at least one item is required"),
      customer_name: z.string().trim().optional(),
      customer_phone: z.string().trim().optional(),
      idempotency_key: z.string().trim().optional(),
    })
    .superRefine((data, ctx) => {
      const type = data.order_type || (data.table_id ? "dine_in" : "takeaway");
      if (type === "dine_in" && !data.table_id) {
        ctx.addIssue({ code: "custom", path: ["table_id"], message: "table_id is required for dine_in orders" });
      }
    });

  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid input", details: parsed.error.format() } });
  }
  const data = parsed.data;

  let restaurantId = data.restaurant_id;
  if (data.table_id) {
    // Public route: resolve the tenant from the table before it is known.
    const t = await systemPool.query("SELECT restaurant_id FROM tables WHERE id = $1", [data.table_id]);
    if (t.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "table not found" } });
    }
    restaurantId = t.rows[0].restaurant_id;
  }
  if (!restaurantId) {
    return res.status(400).json({ error: { code: "validation_error", message: "restaurant_id or table_id is required" } });
  }

  if (await isTenantArchived(restaurantId)) {
    return tenantArchived(res);
  }

  // Self-order can be turned off per restaurant (kiosk/pickup mode gating).
  const rSettings = await systemPool.query("SELECT settings FROM restaurants WHERE id = $1", [restaurantId]);
  const restaurantSettings = (rSettings.rows[0] && rSettings.rows[0].settings) || {};
  if (restaurantSettings.self_order_enabled === false) {
    return res.status(403).json({ error: { code: "self_order_disabled", message: "self order is disabled" } });
  }

  const orderType = data.order_type || (data.table_id ? "dine_in" : "takeaway");
  const table_id = data.table_id || null;

  await runWithTenant(restaurantId, () =>
    createPublicOrderForRestaurant(req, res, data, restaurantId, orderType, table_id)
  );
}

async function createPublicOrderForRestaurant(req, res, data, restaurantId, orderType, table_id) {
  // Resolve customer (best-effort) by phone.
  const customerRow = await resolveCustomer(restaurantId, {
    customer_id: null,
    customer_phone: data.customer_phone,
  });

  // Validate menu items belong to restaurant and are available; charge the
  // live menu price so a client cannot tamper with the total.
  const livePrice = new Map();
  for (const it of data.items) {
    const m = await pool.query(
      `SELECT mi.id, COALESCE(bp.price, mi.price) AS price, mi.is_available, mi.is_active
         FROM menu_items mi
         LEFT JOIN menu_item_branch_prices bp
           ON bp.menu_item_id = mi.id AND bp.restaurant_id = mi.restaurant_id
          AND bp.branch_id = (SELECT id FROM branches WHERE restaurant_id = $2 AND is_default = TRUE LIMIT 1)
        WHERE mi.id = $1 AND mi.restaurant_id = $2`,
      [it.menu_item_id, restaurantId]
    );
    if (m.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "menu item not found" } });
    }
    if (!m.rows[0].is_active || m.rows[0].is_available === false) {
      return res.status(409).json({ error: { code: "item_unavailable", message: "menu item is not available" } });
    }
    livePrice.set(it.menu_item_id, Number(m.rows[0].price));
  }
  const pricedItems = data.items.map((it) => ({
    menu_item_id: it.menu_item_id,
    quantity: it.quantity,
    unit_price: livePrice.get(it.menu_item_id),
  }));

  // Idempotency replay.
  if (data.idempotency_key) {
    const existing = await pool.query(
      `SELECT resource_id FROM idempotency_keys
        WHERE restaurant_id = $1 AND scope = 'orders.create' AND key = $2
          AND expires_at > now()`,
      [restaurantId, data.idempotency_key]
    );
    if (existing.rows.length > 0 && existing.rows[0].resource_id) {
      const ord = await pool.query(
        `SELECT id, status, subtotal, discount_total, tax_amount, grand_total
           FROM orders WHERE id = $1 AND restaurant_id = $2`,
        [existing.rows[0].resource_id, restaurantId]
      );
      if (ord.rows.length > 0) {
        const o = ord.rows[0];
        return res.status(200).json({
          order: {
            id: o.id,
            status: o.status,
            table_id,
            subtotal: o.subtotal,
            discount_total: o.discount_total,
            tax_amount: o.tax_amount,
            grand_total: o.grand_total,
          },
          message: "order already created (idempotent)",
        });
      }
    }
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let created;
    try {
      created = await insertOrderWithItems(client, {
        restaurantId,
        userId: null,
        table_id,
        orderType,
        customer_id: null,
        customerRow,
        delivery_address: null,
        delivery_fee: 0,
        notes: data.customer_name ? `self-order: ${data.customer_name}` : null,
        items: pricedItems,
        branch_id: null,
        allowUnavailable: false,
      });
    } catch (err) {
      await client.query("ROLLBACK");
      if (err.status) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details || null } });
      }
      throw err;
    }
    const { order, orderId } = created;
    await client.query("COMMIT");

    if (data.idempotency_key) {
      try {
        await pool.query(
          `INSERT INTO idempotency_keys
             (restaurant_id, scope, key, request_hash, response_status, response_body, resource_id, expires_at)
           VALUES ($1, 'orders.create', $2, $3, 201, $4, $5, now() + interval '24 hours')
           ON CONFLICT (restaurant_id, scope, key) DO NOTHING`,
          [
            restaurantId,
            data.idempotency_key,
            crypto.createHash("sha256").update(JSON.stringify(req.body)).digest("hex"),
            JSON.stringify({ order: { id: order.id, status: order.status, grand_total: order.grand_total } }),
            orderId,
          ]
        );
      } catch (e) {
        // best-effort
      }
    }

    res.status(201).json({
      order: {
        id: order.id,
        status: order.status,
        order_type: orderType,
        table_id,
        subtotal: order.subtotal,
        discount_total: order.discount_total,
        tax_amount: order.tax_amount,
        grand_total: order.grand_total,
      },
      message: "order created",
    });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

/**
 * GET /api/orders/public/:id — the guest's own order status after self-order.
 * The UUID is the only key the guest has; it is not listed anywhere.
 */
async function publicOrderStatus(req, res) {
  const id = req.params.id;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid order id" } });
  }
  try {
    // Public capability link: the order UUID is the only key, so the lookup
    // must cross tenants before the row's own tenant is known.
    const result = await systemPool.query(
      `SELECT id, restaurant_id, status, payment_status, order_type, created_at
         FROM orders WHERE id = $1`,
      [id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
    }
    const order = result.rows[0];
    if (await isTenantArchived(order.restaurant_id)) {
      return tenantArchived(res);
    }
    delete order.restaurant_id;
    res.json({ order });
  } catch (err) {
    handleError(res, err, req);
  }
}

/**
 * POST /api/orders/:id/invoice/email — send the invoice to a customer address.
 * The invoice must already be issued; the A4 page issues it on demand.
 */
async function emailOrderInvoice(req, res) {
  const { to } = req.body || {};
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(to).trim())) {
    return res.status(400).json({
      error: { code: "validation_error", message: "a valid email address is required" },
    });
  }
  const origin =
    req.headers.origin || `${req.protocol}://${req.get("host")}`;
  try {
    const result = await emailInvoice(req.restaurant_id, req.params.id, String(to).trim(), origin);
    res.json(result);
  } catch (err) {
    const known = ["smtp not configured", "invoice not issued yet", "order not found"];
    const status = known.includes(err.message) ? 400 : 500;
    if (status === 500) return handleError(res, err, req);
    res.status(status).json({ error: { code: "invoice_email_failed", message: err.message } });
  }
}

/**
 * Idempotent loyalty accrual for a completed order.
 * Adds points (floor(grand_total * earn_rate)) and spend to the customer once.
 * Skips orders with no customer or already accrued.
 */
async function accrueLoyaltyForOrder(restaurantId, orderId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const orderRes = await client.query(
      `SELECT customer_id, grand_total, loyalty_accrued_at
         FROM orders WHERE id = $1 AND restaurant_id = $2 FOR UPDATE`,
      [orderId, restaurantId]
    );
    if (orderRes.rows.length === 0) {
      await client.query("ROLLBACK");
      return;
    }
    const order = orderRes.rows[0];
    if (!order.customer_id || order.loyalty_accrued_at) {
      await client.query("ROLLBACK");
      return;
    }
    const rateRes = await client.query(
      "SELECT COALESCE(loyalty_earn_rate, 1) AS rate FROM restaurants WHERE id = $1",
      [restaurantId]
    );
    const rate = Number(rateRes.rows[0]?.rate || 1);
    const grandTotal = Number(order.grand_total || 0);
    const points = Math.floor(grandTotal * rate);
    await client.query(
      `UPDATE customers
          SET loyalty_points = loyalty_points + $1,
              total_spent = COALESCE(total_spent, 0) + $2
        WHERE id = $3 AND restaurant_id = $4`,
      [points, grandTotal, order.customer_id, restaurantId]
    );
    await client.query(
      "UPDATE orders SET loyalty_accrued_at = now() WHERE id = $1 AND restaurant_id = $2",
      [orderId, restaurantId]
    );
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
  } finally {
    client.release();
  }
}

const LOCK_TTL_MS = 5 * 60 * 1000;

async function lockOrder(req, res) {
  const id = req.params.id;
  if (!UUID_RE.test(id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid order id" } });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      "SELECT id, locked_by, locked_at FROM orders WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
      [id, req.restaurant_id]
    );
    if (found.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
    }
    const row = found.rows[0];
    const active =
      row.locked_by &&
      row.locked_at &&
      Date.now() - new Date(row.locked_at).getTime() < LOCK_TTL_MS;
    if (active && row.locked_by !== req.user.sub) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: { code: "order_locked", message: "order is locked by another user" } });
    }
    await client.query(
      "UPDATE orders SET locked_by = $1, locked_at = now() WHERE id = $2 AND restaurant_id = $3",
      [req.user.sub, id, req.restaurant_id]
    );
    await client.query("COMMIT");
    const nameRes = await pool.query("SELECT name FROM staff WHERE id = $1 AND restaurant_id = $2", [req.user.sub, req.restaurant_id]);
    const name = (nameRes.rows[0] && nameRes.rows[0].name) || req.user.role || "staff";
    try {
      const { fanout } = require("../ws/fanout");
      fanout.publish(`restaurant:${req.restaurant_id}`, {
        type: "order:locked",
        orderId: id,
        locked_by: req.user.sub,
        locked_by_name: name,
        restaurant_id: req.restaurant_id,
      });
    } catch (e) {
      /* optional */
    }
    return res.json({ locked_by: req.user.sub, locked_by_name: name, locked_at: new Date().toISOString() });
  } catch (err) {
    try { await client.query("ROLLBACK"); } catch (_) { /* ignore rollback error */ }
    return res.status(500).json({ error: { code: "server_error", message: err.message } });
  } finally {
    client.release();
  }
}

async function unlockOrder(req, res) {
  const id = req.params.id;
  if (!UUID_RE.test(id)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid order id" } });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      "SELECT id, locked_by FROM orders WHERE id = $1 AND restaurant_id = $2 FOR UPDATE",
      [id, req.restaurant_id]
    );
    if (found.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: { code: "not_found", message: "order not found" } });
    }
    const lockedBy = found.rows[0].locked_by;
    if (lockedBy && lockedBy !== req.user.sub && req.user.role !== "admin" && req.user.role !== "manager") {
      await client.query("ROLLBACK");
      return res.status(403).json({ error: { code: "forbidden", message: "only the locker can unlock" } });
    }
    await client.query("UPDATE orders SET locked_by = NULL, locked_at = NULL WHERE id = $1 AND restaurant_id = $2", [id, req.restaurant_id]);
    await client.query("COMMIT");
    try {
      const { fanout } = require("../ws/fanout");
      fanout.publish(`restaurant:${req.restaurant_id}`, {
        type: "order:unlocked",
        orderId: id,
        restaurant_id: req.restaurant_id,
      });
    } catch (e) {
      /* optional */
    }
    return res.json({ ok: true });
  } catch (err) {
    try { await client.query("ROLLBACK"); } catch (_) { /* ignore rollback error */ }
    return res.status(500).json({ error: { code: "server_error", message: err.message } });
  } finally {
    client.release();
  }
}

module.exports = {
  createOrder,
  addOrderItems,
  createPublicOrder,
  changeOrderStatus,
  changeItemStatus,
  changeItemsStatus,
  cancelOrderItem,
  getOrderStatusHistory,
  listOrders,
  lockOrder,
  unlockOrder,
  // Shared with the offline batch so a replayed queue writes the same rows.
  insertOrderWithItems,
  resolveCustomer,
  orderError,
  emailOrderInvoice,
  publicOrderStatus,
  accrueLoyaltyForOrder,
};
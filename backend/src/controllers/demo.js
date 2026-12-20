"use strict";

/**
 * Demo helpers.
 *
 * The demo flag is server-side truth: a page cannot turn the wipe on. Every
 * destructive call needs DEMO_MODE=true and the admin role, and it only ever
 * touches rows of the caller's restaurant.
 */

const { pool } = require("../db/pool");
const config = require("../config");
const { recordAudit } = require("../lib/audit");
const { handleError } = require("../lib/http-error");

const SCOPES = ["orders", "menu", "customers", "inventory", "shifts", "audit"];

function publicStatus(req, res) {
  res.json({ demo_mode: config.demoMode });
}

async function wipe(req, res) {
  if (!config.demoMode) {
    return res.status(403).json({
      error: { code: "demo_disabled", message: "data wipe is only available in demo mode" },
    });
  }
  if (!req.user || req.user.role !== "admin") {
    return res.status(403).json({
      error: { code: "forbidden", message: "only an admin can wipe demo data" },
    });
  }

  const body = req.body || {};
  const scopes = Array.isArray(body.scopes) ? [...new Set(body.scopes)] : [];
  const resetStock = body.reset_stock === true;

  if (scopes.length === 0 && !resetStock) {
    return res.status(400).json({
      error: { code: "validation_error", message: "choose at least one thing to erase" },
    });
  }
  const unknown = scopes.filter((scope) => !SCOPES.includes(scope));
  if (unknown.length > 0) {
    return res.status(400).json({
      error: { code: "validation_error", message: `unknown scope: ${unknown.join(", ")}` },
    });
  }

  const restaurantId = req.restaurant_id;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    if (scopes.includes("orders")) {
      // The order logs are append-only. This transaction may delete the rows of
      // the orders it erases, and SET LOCAL ends with the transaction.
      await client.query("SET LOCAL rman.allow_log_purge = 'on'");
      await client.query("DELETE FROM print_jobs WHERE restaurant_id = $1", [restaurantId]);
      await client.query(
        "DELETE FROM refunds WHERE order_id IN (SELECT id FROM orders WHERE restaurant_id = $1)",
        [restaurantId]
      );
      // Splits go before payments: deleting a payment only nulls the split's
      // payment_id, and a paid split must keep one.
      await client.query(
        "DELETE FROM order_splits WHERE order_id IN (SELECT id FROM orders WHERE restaurant_id = $1)",
        [restaurantId]
      );
      await client.query(
        "DELETE FROM payments WHERE order_id IN (SELECT id FROM orders WHERE restaurant_id = $1)",
        [restaurantId]
      );
      await client.query(
        "DELETE FROM invoice_submissions WHERE order_id IN (SELECT id FROM orders WHERE restaurant_id = $1)",
        [restaurantId]
      );
      await client.query(
        "DELETE FROM order_status_log WHERE order_id IN (SELECT id FROM orders WHERE restaurant_id = $1)",
        [restaurantId]
      );
      await client.query(
        "DELETE FROM order_discounts WHERE order_id IN (SELECT id FROM orders WHERE restaurant_id = $1)",
        [restaurantId]
      );
      await client.query("DELETE FROM order_items WHERE restaurant_id = $1", [restaurantId]);
      await client.query("DELETE FROM orders WHERE restaurant_id = $1", [restaurantId]);
    }

    if (scopes.includes("menu")) {
      await client.query(
        "DELETE FROM inventory_usage WHERE restaurant_id = $1 AND menu_item_id IS NOT NULL",
        [restaurantId]
      );
      await client.query(
        `DELETE FROM combo_components
          WHERE parent_item_id IN (SELECT id FROM menu_items WHERE restaurant_id = $1)
             OR component_item_id IN (SELECT id FROM menu_items WHERE restaurant_id = $1)`,
        [restaurantId]
      );
      await client.query(
        `DELETE FROM menu_item_modifier_groups
          WHERE menu_item_id IN (SELECT id FROM menu_items WHERE restaurant_id = $1)`,
        [restaurantId]
      );
      await client.query("DELETE FROM menu_items WHERE restaurant_id = $1", [restaurantId]);
      await client.query("DELETE FROM categories WHERE restaurant_id = $1", [restaurantId]);
    }

    if (scopes.includes("customers")) {
      await client.query("DELETE FROM customers WHERE restaurant_id = $1", [restaurantId]);
    }

    if (scopes.includes("inventory")) {
      await client.query("DELETE FROM inventory_transactions WHERE restaurant_id = $1", [restaurantId]);
      await client.query("DELETE FROM inventory_usage WHERE restaurant_id = $1", [restaurantId]);
      await client.query(
        `DELETE FROM purchase_order_items
          WHERE purchase_order_id IN (SELECT id FROM purchase_orders WHERE restaurant_id = $1)`,
        [restaurantId]
      );
      await client.query("DELETE FROM purchase_orders WHERE restaurant_id = $1", [restaurantId]);
      await client.query(
        `DELETE FROM inventory_transfer_items
          WHERE transfer_id IN (SELECT id FROM inventory_transfers WHERE restaurant_id = $1)`,
        [restaurantId]
      );
      await client.query("DELETE FROM inventory_transfers WHERE restaurant_id = $1", [restaurantId]);
      await client.query("DELETE FROM inventory_items WHERE restaurant_id = $1", [restaurantId]);
    }

    if (scopes.includes("shifts")) {
      await client.query("DELETE FROM cash_movements WHERE restaurant_id = $1", [restaurantId]);
      await client.query("DELETE FROM shifts WHERE restaurant_id = $1", [restaurantId]);
    }

    if (resetStock) {
      await client.query("UPDATE inventory_items SET quantity = 0 WHERE restaurant_id = $1", [
        restaurantId,
      ]);
    }

    if (scopes.includes("audit")) {
      await client.query("DELETE FROM audit_log WHERE restaurant_id = $1", [restaurantId]);
    }

    // Written last, so wiping the log still leaves one record of the wipe.
    await recordAudit(client, {
      restaurant_id: restaurantId,
      user: req.user,
      action: "demo.wiped",
      entity_type: "demo",
      entity_id: null,
      details: { scopes, reset_stock: resetStock },
    });

    await client.query("COMMIT");
    res.json({ wiped: true, scopes, reset_stock: resetStock });
  } catch (err) {
    await client.query("ROLLBACK");
    handleError(res, err, req);
  } finally {
    client.release();
  }
}

module.exports = { publicStatus, wipe, SCOPES };

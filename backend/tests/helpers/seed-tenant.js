"use strict";

// Phase 9: two private tenants for the generic leak scanner.
//
// Tenant A owns real rows in every table the API can show, with marker text
// in names, labels and notes. Tenant B has its own admin and staff. The
// scanner signs in as B and tries to reach A's rows, then looks for A's ids
// and markers in the response.
//
// Tenant A also owns the tables from the brief override list: daily_expenses,
// table_reservations, service_requests, checklists and their items/runs,
// suppliers/prices, aggregators, production units, cancel reasons, alerts,
// recipe history and order item status log.

const { Pool } = require("pg");
const bcrypt = require("bcryptjs");

const PREFIX_A = "a1000000";
const PREFIX_B = "b2000000";

function makeId(prefix, n) {
  return `${prefix}-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

function idsFor(prefix) {
  const names = [
    "restaurant",
    "staffAdmin",
    "staffWaiter",
    "branch",
    "branch2",
    "table",
    "category",
    "productionUnit",
    "menuItem",
    "menuItem2",
    "modifierGroup",
    "modifier",
    "menuItemModifierGroup",
    "combo",
    "inventoryCategory",
    "inventoryItem",
    "inventoryItem2",
    "inventoryLot",
    "inventoryUsage",
    "supplier",
    "supplierPrice",
    "purchaseOrder",
    "purchaseOrderItem",
    "inventoryCount",
    "inventoryCountItem",
    "inventoryTransfer",
    "inventoryTransferItem",
    "recipeCategory",
    "recipe",
    "recipeLine",
    "recipeCostHistory",
    "recipePriceChange",
    "customer",
    "discount",
    "order",
    "orderItem",
    "orderItemModifier",
    "orderDiscount",
    "orderSplit",
    "payment",
    "refund",
    "shift",
    "cashMovement",
    "schedule",
    "attendance",
    "checklist",
    "checklistItem",
    "checklistRun",
    "checklistRunItem",
    "reservation",
    "serviceRequest",
    "dailyExpense",
    "budget",
    "emailSchedule",
    "printJob",
    "invoiceSubmission",
    "aggregatorChannel",
    "aggregatorMap",
    "aggregatorOrder",
    "aggregatorPush",
    "marginAlert",
    "alertLog",
    "cancelReason",
    "staffDevice",
    "mfaCode",
    "refreshToken",
    "auditLog",
    "syncBatch",
    "receiptDelivery",
  ];
  const out = { restaurant: makeId(prefix, 1) };
  names.slice(1).forEach((name, i) => {
    out[name] = makeId(prefix, i + 2);
  });
  return out;
}

const IDS = {
  a: idsFor(PREFIX_A),
  b: idsFor(PREFIX_B),
};

const MARKER_A = "TENANT_A_MARKER_7Q3";
const MARKER_B = "TENANT_B_MARKER_9X2";

const PHONES = {
  aAdmin: "0590000001",
  aWaiter: "0590000011",
  bAdmin: "0590000002",
  bWaiter: "0590000012",
};

async function withPool(fn) {
  const pool = new Pool({
    connectionString:
      process.env.DATABASE_URL_MIGRATE ||
      process.env.DATABASE_URL ||
      "postgres://restaurant_user:local_dev_password@localhost:5432/restaurant",
  });
  try {
    return await fn(pool);
  } finally {
    await pool.end();
  }
}

const CLEANUP_ORDER = [
  "order_discounts",
  "order_item_modifiers",
  "order_item_status_log",
  "order_status_log",
  "order_splits",
  "order_items",
  "payments",
  "refunds",
  "receipt_deliveries",
  "invoice_submissions",
  "aggregator_status_pushes",
  "aggregator_orders",
  "aggregator_menu_map",
  "aggregator_channels",
  "print_jobs",
  "orders",
  "inventory_counts",
  "inventory_transfers",
  "inventory_transactions",
  "inventory_lots",
  "inventory_stock",
  "inventory_usage",
  "supplier_prices",
  "purchase_orders",
  "combo_components",
  "menu_item_modifier_groups",
  "modifiers",
  "modifier_groups",
  "recipe_cost_history",
  "recipe_price_changes",
  "recipe_lines",
  "recipes",
  "recipe_categories",
  "menu_items",
  "categories",
  "inventory_items",
  "inventory_categories",
  "suppliers",
  "production_units",
  "attendance",
  "cash_movements",
  "schedules",
  "shifts",
  "checklist_runs",
  "checklists",
  "table_reservations",
  "service_requests",
  "daily_expenses",
  "budgets",
  "email_schedules",
  "margin_alerts",
  "alert_log",
  "cancel_reasons",
  "staff_devices",
  "refresh_tokens",
  "audit_log",
  "idempotency_keys",
  "sync_batches",
  "ops_mail_log",
  "zatca_credentials",
  "invoice_sequences",
  "customers",
  "discounts",
  "staff",
  "branches",
  "tables",
  "login_attempts",
  "error_log",
];

async function remove(pool, restaurantId) {
  const client = await pool.connect();
  try {
    // order_status_log and order_item_status_log are append-only by trigger.
    // This is test cleanup on a throwaway database, so bypass triggers for
    // those two deletes, then restore normal mode so FK cascades still work.
    await client.query("SET session_replication_role = replica");
    await client.query("DELETE FROM order_item_status_log WHERE restaurant_id = $1", [restaurantId]);
    await client.query("DELETE FROM order_status_log WHERE restaurant_id = $1", [restaurantId]);
    await client.query("RESET session_replication_role");
    const children = [
      ["purchase_order_items", "purchase_order_id", "purchase_orders"],
      ["inventory_transfer_items", "transfer_id", "inventory_transfers"],
      ["inventory_count_items", "count_id", "inventory_counts"],
      ["checklist_items", "checklist_id", "checklists"],
      ["checklist_run_items", "run_id", "checklist_runs"],
    ];
    const prefix = `${restaurantId.slice(0, 8)}-%`;
    for (const [child, key, parent] of children) {
      await client.query(
        `DELETE FROM ${child} WHERE ${key} IN (SELECT id FROM ${parent} WHERE restaurant_id = $1) OR ${child}.id::text LIKE $2`,
        [restaurantId, prefix]
      );
    }
    await client.query(
      "DELETE FROM purchase_order_items WHERE inventory_item_id IN (SELECT id FROM inventory_items WHERE restaurant_id = $1) OR purchase_order_items.id::text LIKE $2",
      [restaurantId, prefix]
    );
    await client.query(
      "DELETE FROM inventory_count_items WHERE inventory_item_id IN (SELECT id FROM inventory_items WHERE restaurant_id = $1) OR inventory_count_items.id::text LIKE $2",
      [restaurantId, prefix]
    );
    await client.query(
      "DELETE FROM inventory_transfer_items WHERE inventory_item_id IN (SELECT id FROM inventory_items WHERE restaurant_id = $1) OR inventory_transfer_items.id::text LIKE $2",
      [restaurantId, prefix]
    );
    await client.query(
      "DELETE FROM mfa_recovery_codes WHERE staff_id IN (SELECT id FROM staff WHERE restaurant_id = $1) OR mfa_recovery_codes.id::text LIKE $2",
      [restaurantId, prefix]
    );
    for (const table of CLEANUP_ORDER) {
      if (table === "order_item_status_log" || table === "order_status_log") continue;
      await client.query(`DELETE FROM ${table} WHERE restaurant_id = $1`, [restaurantId]);
    }
    await client.query("DELETE FROM restaurants WHERE id = $1", [restaurantId]);
  } finally {
    client.release();
  }
}

async function seedOne(pool, prefix, ids, marker, phones, passwordHash) {
  const r = ids.restaurant;
  const mark = `${marker} `;
  const stamp = prefix;

  await pool.query(
    `INSERT INTO restaurants (id, name, legal_name, vat_number, cr_number, phone, address,
                              timezone, currency, tax_mode, tax_rate, service_charge_rate, settings, is_active)
     VALUES ($1, $2, $2, $3, $3, $4, $5, 'Asia/Riyadh', 'SAR', 'inclusive', 0.15, 0, '{}'::jsonb, TRUE)`,
    [r, `${mark}Restaurant`, `3000000000${prefix}`, `0110000${prefix}`, "Riyadh"]
  );

  await pool.query(
    `INSERT INTO staff (id, restaurant_id, name, phone, role, password_hash, pin_hash,
                        monthly_salary, hourly_rate, is_active)
     VALUES ($1, $2, $3, $4, 'admin', $5, 'x', 3000, 0, TRUE),
            ($6, $2, $7, $8, 'waiter', $5, 'x', NULL, 15, TRUE)`,
    [
      ids.staffAdmin,
      r,
      `${mark}Admin ${stamp}`,
      phones.admin,
      passwordHash,
      ids.staffWaiter,
      `${mark}Waiter ${stamp}`,
      phones.waiter,
    ]
  );

  await pool.query(
    `INSERT INTO branches (id, restaurant_id, name, is_default, settings)
     VALUES ($1, $2, $3, TRUE, '{}'::jsonb), ($4, $2, $5, FALSE, '{}'::jsonb)`,
    [ids.branch, r, `${mark}Branch`, ids.branch2, `${mark}Branch Two`]
  );

  await pool.query(
    `INSERT INTO tables (id, restaurant_id, table_number, capacity, area, status)
     VALUES ($1, $2, $3, 4, $4, 'free')`,
    [ids.table, r, Number(prefix === PREFIX_A ? 901 : 902), `${mark}Hall`]
  );

  await pool.query(
    `INSERT INTO production_units (id, restaurant_id, branch_id, name, station_kind, is_default)
     VALUES ($1, $2, $3, $4, 'kitchen', TRUE)`,
    [ids.productionUnit, r, ids.branch, `${mark}Kitchen Unit`]
  );

  await pool.query(
    `INSERT INTO categories (id, restaurant_id, name, station, production_unit_id)
     VALUES ($1, $2, $3, 'kitchen', $4)`,
    [ids.category, r, `${mark}Category`, ids.productionUnit]
  );

  await pool.query(
    `INSERT INTO menu_items (id, restaurant_id, category_id, name, price, cost, production_unit_id)
     VALUES ($1, $2, $3, $4, 12, 4, $5), ($6, $2, $3, $7, 5, 2, $5)`,
    [
      ids.menuItem,
      r,
      ids.category,
      `${mark}Dish`,
      ids.productionUnit,
      ids.menuItem2,
      `${mark}Side`,
    ]
  );

  await pool.query(
    `INSERT INTO modifier_groups (id, restaurant_id, name, selection_type)
     VALUES ($1, $2, $3, 'single')`,
    [ids.modifierGroup, r, `${mark}Extras`]
  );
  await pool.query(
    `INSERT INTO modifiers (id, restaurant_id, group_id, name, price_delta)
     VALUES ($1, $2, $3, $4, 2)`,
    [ids.modifier, r, ids.modifierGroup, `${mark}Extra Cheese`]
  );
  await pool.query(
    `INSERT INTO menu_item_modifier_groups (id, restaurant_id, menu_item_id, group_id)
     VALUES ($1, $2, $3, $4)`,
    [ids.menuItemModifierGroup, r, ids.menuItem, ids.modifierGroup]
  );
  await pool.query(
    `INSERT INTO combo_components (id, restaurant_id, parent_item_id, component_item_id, qty)
     VALUES ($1, $2, $3, $4, 1)`,
    [ids.combo, r, ids.menuItem, ids.menuItem2]
  );

  await pool.query(
    `INSERT INTO suppliers (id, restaurant_id, name, phone, email)
     VALUES ($1, $2, $3, '0501234567', 'supplier@example.local')`,
    [ids.supplier, r, `${mark}Supplier`]
  );
  await pool.query(
    `INSERT INTO inventory_categories (id, restaurant_id, name, material_type)
     VALUES ($1, $2, $3, 'food')`,
    [ids.inventoryCategory, r, `${mark}Food`]
  );
  await pool.query(
    `INSERT INTO inventory_items (id, restaurant_id, name, unit, quantity, min_quantity, unit_cost,
                                  branch_id, category_id, supplier_id, material_type, expiry_date)
     VALUES ($1, $2, $3, 'kg', 10, 1, 5, $4, $5, $6, 'food', CURRENT_DATE + 30),
            ($7, $2, $8, 'kg', 5, 1, 4, $4, $5, $6, 'food', CURRENT_DATE + 30)`,
    [
      ids.inventoryItem,
      r,
      `${mark}Flour`,
      ids.branch,
      ids.inventoryCategory,
      ids.supplier,
      ids.inventoryItem2,
      `${mark}Sugar`,
    ]
  );
  await pool.query(
    `INSERT INTO inventory_stock (restaurant_id, inventory_item_id, branch_id, quantity, min_quantity)
     VALUES ($1, $2, $3, 10, 1)
     ON CONFLICT (restaurant_id, inventory_item_id, branch_id)
     DO UPDATE SET quantity = EXCLUDED.quantity, min_quantity = EXCLUDED.min_quantity`,
    [r, ids.inventoryItem, ids.branch]
  );
  await pool.query(
    `INSERT INTO inventory_lots (id, restaurant_id, inventory_item_id, branch_id, batch_no,
                                 expiry_date, received_qty, remaining_qty, unit_cost)
     VALUES ($1, $2, $3, $4, $5, CURRENT_DATE + 30, 5, 5, 5)`,
    [ids.inventoryLot, r, ids.inventoryItem, ids.branch, `${mark}Lot`]
  );
  await pool.query(
    `INSERT INTO inventory_transactions (restaurant_id, inventory_item_id, type, qty_change, qty_after,
                                         unit_cost, staff_id, note, branch_id)
     VALUES ($1, $2, 'purchase', 5, 10, 5, $3, $4, $5)`,
    [r, ids.inventoryItem, ids.staffAdmin, `${mark}purchase`, ids.branch]
  );
  await pool.query(
    `INSERT INTO inventory_usage (id, restaurant_id, menu_item_id, inventory_item_id, qty_per_unit, group_type)
     VALUES ($1, $2, $3, $4, 0.5, 'food')`,
    [ids.inventoryUsage, r, ids.menuItem, ids.inventoryItem]
  );
  await pool.query(
    `INSERT INTO supplier_prices (id, restaurant_id, supplier_id, inventory_item_id, unit_cost)
     VALUES ($1, $2, $3, $4, 5)`,
    [ids.supplierPrice, r, ids.supplier, ids.inventoryItem]
  );
  await pool.query(
    `INSERT INTO purchase_orders (id, restaurant_id, supplier, status, branch_id, supplier_id)
     VALUES ($1, $2, $3, 'ordered', $4, $5)`,
    [ids.purchaseOrder, r, `${mark}Supplier`, ids.branch, ids.supplier]
  );
  await pool.query(
    `INSERT INTO purchase_order_items (id, purchase_order_id, inventory_item_id, quantity, unit_cost)
     VALUES ($1, $2, $3, 2, 5)`,
    [ids.purchaseOrderItem, ids.purchaseOrder, ids.inventoryItem]
  );
  await pool.query(
    `INSERT INTO inventory_counts (id, restaurant_id, branch_id, status, notes)
     VALUES ($1, $2, $3, 'draft', $4)`,
    [ids.inventoryCount, r, ids.branch, `${mark}count`]
  );
  await pool.query(
    `INSERT INTO inventory_count_items (id, count_id, inventory_item_id, unit, book_quantity)
     VALUES ($1, $2, $3, 'kg', 10)`,
    [ids.inventoryCountItem, ids.inventoryCount, ids.inventoryItem]
  );
  await pool.query(
    `INSERT INTO inventory_transfers (id, restaurant_id, from_branch_id, to_branch_id, status, notes)
     VALUES ($1, $2, $3, $4, 'in_transit', $5)`,
    [ids.inventoryTransfer, r, ids.branch, ids.branch2, `${mark}transfer`]
  );
  await pool.query(
    `INSERT INTO inventory_transfer_items (id, transfer_id, inventory_item_id, to_inventory_item_id,
                                           item_name, item_unit, quantity, unit_cost)
     VALUES ($1, $2, $3, $4, $5, 'kg', 1, 5)`,
    [
      ids.inventoryTransferItem,
      ids.inventoryTransfer,
      ids.inventoryItem,
      ids.inventoryItem2,
      `${mark}Flour`,
    ]
  );

  await pool.query(
    `INSERT INTO recipe_categories (id, restaurant_id, name, kind)
     VALUES ($1, $2, $3, 'dish')`,
    [ids.recipeCategory, r, `${mark}Dishes`]
  );
  await pool.query(
    `INSERT INTO recipes (id, restaurant_id, recipe_category_id, name, price)
     VALUES ($1, $2, $3, $4, 10)`,
    [ids.recipe, r, ids.recipeCategory, `${mark}Recipe`]
  );
  await pool.query(
    `INSERT INTO recipe_lines (id, restaurant_id, recipe_id, material_id, group_type, qty)
     VALUES ($1, $2, $3, $4, 'food', 0.5)`,
    [ids.recipeLine, r, ids.recipe, ids.inventoryItem]
  );
  await pool.query(
    `INSERT INTO recipe_cost_history (id, restaurant_id, recipe_id, captured_on, price, portion_cost)
     VALUES ($1, $2, $3, CURRENT_DATE, 10, 2.5)`,
    [ids.recipeCostHistory, r, ids.recipe]
  );
  await pool.query(
    `INSERT INTO recipe_price_changes (restaurant_id, recipe_id, old_price, new_price, source)
     VALUES ($1, $2, 10, 12, 'suggested')`,
    [r, ids.recipe]
  );

  await pool.query(
    `INSERT INTO customers (id, restaurant_id, name, phone)
     VALUES ($1, $2, $3, $4)`,
    [ids.customer, r, `${mark}Customer`, `0599${prefix === PREFIX_A ? "000001" : "000002"}`]
  );

  await pool.query(
    `INSERT INTO discounts (id, restaurant_id, name, type, value, scope, promotion_kind)
     VALUES ($1, $2, $3, 'percent', 10, 'order', 'manual')`,
    [ids.discount, r, `${mark}Discount`]
  );

  await pool.query(
    `INSERT INTO orders (id, restaurant_id, order_number, order_type, status, payment_status,
                         table_id, customer_id, created_by, subtotal, grand_total, branch_id, notes)
     VALUES ($1, $2, $3, 'dine_in', 'pending', 'unpaid', $4, $5, $6, 12, 12, $7, $8)`,
    [
      ids.order,
      r,
      prefix === PREFIX_A ? 990001 : 990002,
      ids.table,
      ids.customer,
      ids.staffAdmin,
      ids.branch,
      `${mark}order`,
    ]
  );
  await pool.query(
    `INSERT INTO order_items (id, restaurant_id, order_id, menu_item_id, name_snapshot,
                              unit_price, qty, line_total, status, production_unit_id)
     VALUES ($1, $2, $3, $4, $5, 12, 1, 12, 'pending', $6)`,
    [ids.orderItem, r, ids.order, ids.menuItem, `${mark}Dish`, ids.productionUnit]
  );
  await pool.query(
    `INSERT INTO order_item_modifiers (id, restaurant_id, order_item_id, modifier_id, name_snapshot, qty)
     VALUES ($1, $2, $3, $4, $5, 1)`,
    [ids.orderItemModifier, r, ids.orderItem, ids.modifier, `${mark}Extra Cheese`]
  );
  await pool.query(
    `INSERT INTO order_status_log (restaurant_id, order_id, from_status, to_status, changed_by, source)
     VALUES ($1, $2, 'confirmed', 'pending', $3, 'pos')`,
    [r, ids.order, ids.staffAdmin]
  );
  await pool.query(
    `INSERT INTO order_item_status_log (restaurant_id, order_id, order_item_id, from_status, to_status, source)
     VALUES ($1, $2, $3, 'preparing', 'pending', 'pos')`,
    [r, ids.order, ids.orderItem]
  );
  await pool.query(
    `INSERT INTO order_discounts (id, restaurant_id, order_id, discount_id, type, value, amount, applied_by)
     VALUES ($1, $2, $3, $4, 'percent', 10, 1, $5)`,
    [ids.orderDiscount, r, ids.order, ids.discount, ids.staffAdmin]
  );
  await pool.query(
    `INSERT INTO order_splits (id, restaurant_id, order_id, label, amount_due, status)
     VALUES ($1, $2, $3, $4, 5, 'open')`,
    [ids.orderSplit, r, ids.order, `${mark}Split`]
  );
  await pool.query(
    `INSERT INTO payments (id, restaurant_id, order_id, method, amount, idempotency_key, status, received_by)
     VALUES ($1, $2, $3, 'cash', 12, $4, 'captured', $5)`,
    [ids.payment, r, ids.order, `${mark}payment`, ids.staffAdmin]
  );
  await pool.query(
    `INSERT INTO refunds (id, restaurant_id, order_id, payment_id, amount, refund_method,
                          reason_code, requested_by, status)
     VALUES ($1, $2, $3, $4, 2, 'cash', 'quality', $5, 'pending')`,
    [ids.refund, r, ids.order, ids.payment, ids.staffAdmin]
  );

  await pool.query(
    `INSERT INTO shifts (id, restaurant_id, staff_id, status, opening_cash)
     VALUES ($1, $2, $3, 'open', 0)`,
    [ids.shift, r, ids.staffAdmin]
  );
  await pool.query(
    `INSERT INTO cash_movements (id, restaurant_id, shift_id, kind, amount, reason_code, created_by)
     VALUES ($1, $2, $3, 'paid_out', 5, 'supplies', $4)`,
    [ids.cashMovement, r, ids.shift, ids.staffAdmin]
  );
  await pool.query(
    `INSERT INTO schedules (id, restaurant_id, staff_id, work_date, start_time, end_time)
     VALUES ($1, $2, $3, CURRENT_DATE, '09:00', '17:00')`,
    [ids.schedule, r, ids.staffWaiter]
  );
  await pool.query(
    `INSERT INTO attendance (id, restaurant_id, staff_id, schedule_id, work_date, status)
     VALUES ($1, $2, $3, $4, CURRENT_DATE, 'present')`,
    [ids.attendance, r, ids.staffWaiter, ids.schedule]
  );

  await pool.query(
    `INSERT INTO checklists (id, restaurant_id, kind)
     VALUES ($1, $2, 'opening')`,
    [ids.checklist, r]
  );
  await pool.query(
    `INSERT INTO checklist_items (id, checklist_id, label)
     VALUES ($1, $2, $3)`,
    [ids.checklistItem, ids.checklist, `${mark}Opening Task`]
  );
  await pool.query(
    `INSERT INTO checklist_runs (id, restaurant_id, shift_id, checklist_id, kind, status)
     VALUES ($1, $2, $3, $4, 'opening', 'open')`,
    [ids.checklistRun, r, ids.shift, ids.checklist]
  );
  await pool.query(
    `INSERT INTO checklist_run_items (id, run_id, item_id, label)
     VALUES ($1, $2, $3, $4)`,
    [ids.checklistRunItem, ids.checklistRun, ids.checklistItem, `${mark}Opening Task`]
  );

  await pool.query(
    `INSERT INTO table_reservations (id, restaurant_id, table_id, guest_name, guest_phone,
                                     party_size, reserved_at, status, note)
     VALUES ($1, $2, $3, $4, '0595000000', 2, now() + interval '1 hour', 'requested', $5)`,
    [ids.reservation, r, ids.table, `${mark}Guest`, `${mark}reservation`]
  );
  await pool.query(
    `INSERT INTO service_requests (id, restaurant_id, table_id, kind, note, created_by)
     VALUES ($1, $2, $3, 'waiter', $4, $5)`,
    [ids.serviceRequest, r, ids.table, `${mark}service`, ids.staffWaiter]
  );
  await pool.query(
    `INSERT INTO daily_expenses (id, restaurant_id, branch_id, expense_date, category, amount, note, created_by)
     VALUES ($1, $2, $3, CURRENT_DATE, 'supplies', 10, $4, $5)`,
    [ids.dailyExpense, r, ids.branch, `${mark}expense`, ids.staffAdmin]
  );
  await pool.query(
    `INSERT INTO budgets (id, restaurant_id, period, category, amount)
     VALUES ($1, $2, '2026-12', 'food', 500)`,
    [ids.budget, r]
  );
  await pool.query(
    `INSERT INTO email_schedules (id, restaurant_id, recipient_email, report, period, hour_utc)
     VALUES ($1, $2, 'tenant-leak@example.local', 'sales', 'day', 8)`,
    [ids.emailSchedule, r]
  );

  await pool.query(
    `INSERT INTO print_jobs (id, restaurant_id, type, order_id, station, payload, status)
     VALUES ($1, $2, 'kitchen_ticket', $3, 'kitchen', $4::jsonb, 'queued')`,
    [ids.printJob, r, ids.order, JSON.stringify({ marker })]
  );
  await pool.query(
    `INSERT INTO invoice_submissions (id, restaurant_id, order_id, invoice_uuid, phase, status)
     VALUES ($1, $2, $3, $4, 'generation', 'pending')`,
    [ids.invoiceSubmission, r, ids.order, ids.invoiceSubmission]
  );
  await pool.query(
    `INSERT INTO invoice_sequences (restaurant_id, year, prefix, next_number)
     VALUES ($1, 2099, $2, 1)`,
    [r, prefix === PREFIX_A ? "A" : "B"]
  );

  await pool.query(
    `INSERT INTO aggregator_channels (id, restaurant_id, provider, api_key_hash, webhook_url, branch_id)
     VALUES ($1, $2, 'hungerstation', $3, 'https://example.local/hook', $4)`,
    [ids.aggregatorChannel, r, `${mark}hash`, ids.branch]
  );
  await pool.query(
    `INSERT INTO aggregator_menu_map (id, restaurant_id, channel_id, external_item_id, menu_item_id)
     VALUES ($1, $2, $3, $4, $5)`,
    [ids.aggregatorMap, r, ids.aggregatorChannel, `${mark}EXT-1`, ids.menuItem]
  );
  await pool.query(
    `INSERT INTO aggregator_orders (id, restaurant_id, channel_id, external_order_id, order_id, status)
     VALUES ($1, $2, $3, $4, $5, 'accepted')`,
    [ids.aggregatorOrder, r, ids.aggregatorChannel, `${mark}EXT-ORDER`, ids.order]
  );
  await pool.query(
    `INSERT INTO aggregator_status_pushes (id, restaurant_id, aggregator_order_id, status)
     VALUES ($1, $2, $3, 'accepted')`,
    [ids.aggregatorPush, r, ids.aggregatorOrder]
  );

  await pool.query(
    `INSERT INTO margin_alerts (id, restaurant_id, menu_item_id, price, cost, margin_pct, target_pct, suggested_price)
     VALUES ($1, $2, $3, 12, 8, 33, 60, 20)`,
    [ids.marginAlert, r, ids.menuItem]
  );
  await pool.query(
    `INSERT INTO alert_log (id, restaurant_id, kind, subject_key, detail)
     VALUES ($1, $2, 'low_stock', $3, $4::jsonb)`,
    [ids.alertLog, r, `${mark}stock`, JSON.stringify({ marker, detail: `${mark}detail` })]
  );
  await pool.query(
    `INSERT INTO cancel_reasons (id, restaurant_id, code, name, usage)
     VALUES ($1, $2, 'quality_issue', $3, 'cancel')`,
    [ids.cancelReason, r, `${mark}Quality`]
  );
  await pool.query(
    `INSERT INTO staff_devices (id, staff_id, restaurant_id, device_id, device_name)
     VALUES ($1, $2, $3, $4, $5)`,
    [ids.staffDevice, ids.staffAdmin, r, `${mark}device`, `${mark}Phone`]
  );
  await pool.query(
    `INSERT INTO mfa_recovery_codes (id, staff_id, code_hash)
     VALUES ($1, $2, $3)`,
    [ids.mfaCode, ids.staffAdmin, `${mark}code`]
  );
  await pool.query(
    `INSERT INTO refresh_tokens (id, restaurant_id, staff_id, token_hash, family_id, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + interval '1 day')`,
    [ids.refreshToken, r, ids.staffAdmin, `${mark}token`, ids.refreshToken]
  );
  await pool.query(
    `INSERT INTO audit_log (id, restaurant_id, actor_id, action, entity_type, entity_id, details)
     VALUES ($1, $2, $3, 'leak_seed', 'order', $4, $5::jsonb)`,
    [ids.auditLog, r, ids.staffAdmin, ids.order, JSON.stringify({ marker })]
  );
  await pool.query(
    `INSERT INTO idempotency_keys (restaurant_id, scope, key, request_hash, resource_id, expires_at)
     VALUES ($1, 'orders.create', $2, $3, $4, now() + interval '1 hour')`,
    [r, `${mark}idem`, `${mark}hash`, ids.order]
  );
  await pool.query(
    `INSERT INTO sync_batches (id, restaurant_id, batch_id, created_by, results)
     VALUES ($1, $2, $3, $4, '[]'::jsonb)`,
    [ids.syncBatch, r, ids.syncBatch, ids.staffAdmin]
  );
  await pool.query(
    `INSERT INTO ops_mail_log (restaurant_id, kind, day)
     VALUES ($1, 'daily_summary', CURRENT_DATE)`,
    [r]
  );
  await pool.query(
    `INSERT INTO zatca_credentials (restaurant_id, environment, csid)
     VALUES ($1, 'sandbox', $2)`,
    [r, `${mark}csid`]
  );
  await pool.query(
    `INSERT INTO receipt_deliveries (id, restaurant_id, order_id, invoice_number, provider, status)
     VALUES ($1, $2, $3, 'INV-A', 'email', 'sent')`,
    [ids.receiptDelivery, r, ids.order]
  );
  await pool.query(
    `INSERT INTO login_attempts (restaurant_id, phone, successful, ip, user_agent)
     VALUES ($1, $2, FALSE, '127.0.0.1', $3)`,
    [r, phones.admin, `${mark}agent`]
  );
  await pool.query(
    `INSERT INTO error_log (restaurant_id, method, path, status, message)
     VALUES ($1, 'GET', '/api/orders', 500, $2)`,
    [r, `${mark}error`]
  );
}

async function seedLeakTenants() {
  return withPool(async (pool) => {
    await remove(pool, IDS.a.restaurant);
    await remove(pool, IDS.b.restaurant);
    const passwordHash = await bcrypt.hash("Password@1234", 10);
    await seedOne(pool, PREFIX_A, IDS.a, MARKER_A, { admin: PHONES.aAdmin, waiter: PHONES.aWaiter }, passwordHash);
    await seedOne(pool, PREFIX_B, IDS.b, MARKER_B, { admin: PHONES.bAdmin, waiter: PHONES.bWaiter }, passwordHash);
    return {
      a: IDS.a,
      b: IDS.b,
      markerA: MARKER_A,
      markerB: MARKER_B,
      phones: PHONES,
    };
  });
}

async function cleanupLeakTenants() {
  return withPool(async (pool) => {
    await remove(pool, IDS.a.restaurant);
    await remove(pool, IDS.b.restaurant);
  });
}

module.exports = {
  seedLeakTenants,
  cleanupLeakTenants,
  removeLeakTenant: remove,
  IDS,
  MARKER_A,
  MARKER_B,
  PHONES,
};

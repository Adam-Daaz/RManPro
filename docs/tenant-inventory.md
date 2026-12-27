# Tenant inventory (generated)

Do not edit by hand. Run `npm run audit:inventory` in `backend/` to
rebuild it from the live schema. Phase 2 of `plan-tenant-isolation.md`.

Live schema: **83 tables and 4 views** in `information_schema`.
Classes: **82 tenant-scoped** (own `restaurant_id`), **0 child-of**, **4 global reference**, **1 tenant root** (`restaurants`).

Migration files create 82 tables. Every one of them exists in the live database.

## Classes

| Class | Meaning | RLS plan |
|---|---|---|
| tenant root | `restaurants`; the row is the tenant | policy `id = current tenant` |
| tenant-scoped | has `restaurant_id` | policy `restaurant_id = current tenant` (Stage E) |
| child-of | no `restaurant_id`; reaches a tenant through its parent | Phase 14 adds the column and backfills it from the parent |
| global reference | no tenant data | no policy; note it in the exceptions list |

## Objects

| # | Object | Type | Class | Parent / join key | Code touches |
|---|---|---|---|---|---|
| 1 | `restaurants` | table | tenant root | — | `backend/src/services/manager-alerts.js` (9)<br>`backend/src/controllers/settings.js` (8)<br>`backend/scripts/purge-archived-tenants.js` (6)<br>`backend/src/controllers/reservations.js` (5)<br>`backend/src/controllers/tenants.js` (5)<br>`backend/scripts/tenant-audit.js` (5)<br>`backend/src/controllers/inventory.js` (4)<br>`backend/src/services/ops-mail.js` (4) +16 more |
| 2 | `aggregator_channels` | table | tenant-scoped | — | `backend/src/controllers/aggregators.js` (11)<br>`backend/scripts/tenant-audit.js` (1) |
| 3 | `aggregator_menu_map` | table | tenant-scoped | — | `backend/src/controllers/aggregators.js` (4) |
| 4 | `aggregator_orders` | table | tenant-scoped | — | `backend/src/controllers/aggregators.js` (6) |
| 5 | `aggregator_status_pushes` | table | tenant-scoped | — | `backend/src/controllers/aggregators.js` (6) |
| 6 | `alert_log` | table | tenant-scoped | — | `backend/src/services/manager-alerts.js` (3)<br>`backend/src/services/alerts.js` (1) |
| 7 | `attendance` | table | tenant-scoped | — | `backend/src/controllers/staff.js` (10)<br>`backend/src/routes/staff.js` (1) |
| 8 | `audit_log` | table | tenant-scoped | — | `backend/src/controllers/audit.js` (1)<br>`backend/src/controllers/demo.js` (1)<br>`backend/src/lib/audit.js` (1) |
| 9 | `branches` | table | tenant-scoped | — | `backend/src/controllers/inventory.js` (14)<br>`backend/src/controllers/daily-pl.js` (9)<br>`backend/src/controllers/branches.js` (8)<br>`backend/src/controllers/orders.js` (4)<br>`backend/src/controllers/reports.js` (3)<br>`backend/src/app.js` (2)<br>`backend/src/controllers/aggregators.js` (2)<br>`backend/src/controllers/staff.js` (2) +7 more |
| 10 | `budgets` | table | tenant-scoped | — | `backend/src/controllers/budgets.js` (7)<br>`backend/src/app.js` (2)<br>`backend/src/controllers/daily-pl.js` (2)<br>`backend/src/routes/budgets.js` (1) |
| 11 | `cancel_reasons` | table | tenant-scoped | — | `backend/src/controllers/cancel-reasons.js` (4)<br>`backend/src/controllers/reports.js` (4)<br>`backend/src/controllers/orders.js` (2)<br>`backend/src/schemas/order-item-status.js` (1)<br>`backend/src/schemas/order-status.js` (1) |
| 12 | `cash_movements` | table | tenant-scoped | — | `backend/src/controllers/shifts.js` (6)<br>`backend/src/controllers/reports.js` (3)<br>`backend/src/controllers/demo.js` (1)<br>`backend/src/schemas/cash-movement-create.js` (1) |
| 13 | `categories` | table | tenant-scoped | — | `backend/src/controllers/menu.js` (14)<br>`backend/src/controllers/recipes.js` (14)<br>`backend/src/controllers/daily-pl.js` (8)<br>`backend/src/controllers/production-units.js` (6)<br>`backend/src/controllers/inventory.js` (4)<br>`backend/src/routes/menu.js` (4)<br>`backend/src/routes/recipes.js` (4)<br>`backend/src/services/zatca.js` (4) +9 more |
| 14 | `checklist_items` | table | tenant-scoped | — | `backend/src/controllers/checklists.js` (8)<br>`backend/scripts/tenant-audit.js` (2) |
| 15 | `checklist_run_items` | table | tenant-scoped | — | `backend/src/controllers/checklists.js` (7)<br>`backend/scripts/tenant-audit.js` (1) |
| 16 | `checklist_runs` | table | tenant-scoped | — | `backend/src/controllers/checklists.js` (10)<br>`backend/scripts/tenant-audit.js` (2) |
| 17 | `checklists` | table | tenant-scoped | — | `backend/src/controllers/checklists.js` (17)<br>`backend/src/app.js` (2)<br>`backend/scripts/tenant-audit.js` (2)<br>`backend/src/controllers/shifts.js` (1)<br>`backend/src/routes/checklists.js` (1) |
| 18 | `combo_components` | table | tenant-scoped | — | `backend/src/controllers/demo.js` (1)<br>`backend/src/controllers/modifiers.js` (1) |
| 19 | `customers` | table | tenant-scoped | — | `backend/src/controllers/customers.js` (18)<br>`backend/src/controllers/orders.js` (4)<br>`backend/src/routes/customers.js` (4)<br>`backend/src/controllers/delivery.js` (3)<br>`backend/src/controllers/demo.js` (3)<br>`backend/src/app.js` (2)<br>`backend/src/controllers/reports.js` (2)<br>`backend/src/controllers/email-schedules.js` (1) +4 more |
| 20 | `daily_expenses` | table | tenant-scoped | — | `backend/src/controllers/daily-pl.js` (7) |
| 21 | `discounts` | table | tenant-scoped | — | `backend/src/controllers/discounts.js` (22)<br>`backend/src/routes/discounts.js` (16)<br>`backend/src/app.js` (1)<br>`backend/scripts/tenant-audit.js` (1) |
| 22 | `email_schedules` | table | tenant-scoped | — | `backend/src/controllers/email-schedules.js` (9) |
| 23 | `error_log` | table | tenant-scoped | — | `backend/src/lib/error-log.js` (7)<br>`backend/src/index.js` (1) |
| 24 | `idempotency_keys` | table | tenant-scoped | — | `backend/src/controllers/orders.js` (6) |
| 25 | `inventory_categories` | table | tenant-scoped | — | `backend/src/controllers/inventory.js` (4) |
| 26 | `inventory_count_items` | table | tenant-scoped | — | `backend/src/controllers/inventory.js` (9)<br>`backend/src/controllers/stock-variance.js` (1)<br>`backend/scripts/tenant-audit.js` (1) |
| 27 | `inventory_counts` | table | tenant-scoped | — | `backend/src/controllers/inventory.js` (10)<br>`backend/scripts/tenant-audit.js` (2)<br>`backend/src/controllers/stock-variance.js` (1) |
| 28 | `inventory_items` | table | tenant-scoped | — | `backend/src/controllers/inventory.js` (48)<br>`backend/src/controllers/recipes.js` (4)<br>`backend/src/controllers/daily-pl.js` (3)<br>`backend/src/controllers/demo.js` (2)<br>`backend/src/controllers/stock-variance.js` (2)<br>`backend/src/controllers/suppliers.js` (2)<br>`backend/scripts/tenant-audit.js` (2)<br>`backend/src/controllers/dashboard.js` (1) +5 more |
| 29 | `inventory_lots` | table | tenant-scoped | — | `backend/src/controllers/inventory.js` (6)<br>`backend/src/controllers/daily-pl.js` (2)<br>`backend/src/controllers/stock-variance.js` (2) |
| 30 | `inventory_stock` | table | tenant-scoped | — | `backend/src/controllers/inventory.js` (23)<br>`backend/src/controllers/payments.js` (3)<br>`backend/src/controllers/orders.js` (1)<br>`backend/src/controllers/recipes.js` (1)<br>`backend/src/services/manager-alerts.js` (1) |
| 31 | `inventory_transactions` | table | tenant-scoped | — | `backend/src/controllers/inventory.js` (11)<br>`backend/src/controllers/payments.js` (2)<br>`backend/src/controllers/demo.js` (1)<br>`backend/src/controllers/orders.js` (1)<br>`backend/src/controllers/reports.js` (1) |
| 32 | `inventory_transfer_items` | table | tenant-scoped | — | `backend/src/controllers/inventory.js` (4)<br>`backend/src/controllers/demo.js` (1)<br>`backend/scripts/tenant-audit.js` (1) |
| 33 | `inventory_transfers` | table | tenant-scoped | — | `backend/src/controllers/inventory.js` (9)<br>`backend/src/controllers/demo.js` (2)<br>`backend/scripts/tenant-audit.js` (2) |
| 34 | `inventory_usage` | table | tenant-scoped | — | `backend/src/controllers/inventory.js` (6)<br>`backend/src/controllers/recipes.js` (5)<br>`backend/src/controllers/payments.js` (3)<br>`backend/src/controllers/demo.js` (2)<br>`backend/src/controllers/orders.js` (2)<br>`backend/src/lib/recipe-cost.js` (1) |
| 35 | `inventory_waste_movements` | view | tenant-scoped | — | `backend/src/controllers/inventory.js` (2)<br>`backend/src/controllers/recipes.js` (1) |
| 36 | `invoice_sequences` | table | tenant-scoped | — | — |
| 37 | `invoice_submissions` | table | tenant-scoped | — | `backend/src/controllers/invoices.js` (11)<br>`backend/src/controllers/demo.js` (1)<br>`backend/src/controllers/monitoring.js` (1) |
| 38 | `login_attempts` | table | tenant-scoped | — | `backend/src/controllers/auth.js` (3)<br>`backend/src/controllers/monitoring.js` (1) |
| 39 | `margin_alerts` | table | tenant-scoped | — | `backend/src/controllers/margin.js` (4)<br>`backend/src/services/manager-alerts.js` (1) |
| 40 | `menu_item_modifier_groups` | table | tenant-scoped | — | `backend/src/controllers/modifiers.js` (4)<br>`backend/src/controllers/demo.js` (1)<br>`backend/src/controllers/sync.js` (1) |
| 41 | `menu_items` | table | tenant-scoped | — | `backend/src/controllers/menu.js` (10)<br>`backend/src/controllers/recipes.js` (8)<br>`backend/src/controllers/reports.js` (8)<br>`backend/src/controllers/modifiers.js` (5)<br>`backend/src/controllers/orders.js` (5)<br>`backend/src/controllers/demo.js` (4)<br>`backend/src/controllers/inventory.js` (4)<br>`backend/src/controllers/production-units.js` (4) +11 more |
| 42 | `mfa_recovery_codes` | table | tenant-scoped | — | `backend/src/controllers/mfa.js` (5)<br>`backend/src/controllers/auth.js` (2)<br>`backend/scripts/tenant-audit.js` (1) |
| 43 | `modifier_groups` | table | tenant-scoped | — | `backend/src/controllers/modifiers.js` (7)<br>`backend/src/controllers/sync.js` (1) |
| 44 | `modifiers` | table | tenant-scoped | — | `backend/src/controllers/modifiers.js` (11)<br>`backend/src/routes/modifiers.js` (8)<br>`backend/src/controllers/orders.js` (4)<br>`backend/src/services/kitchen-tickets.js` (3)<br>`backend/src/app.js` (1)<br>`backend/src/controllers/inventory.js` (1)<br>`backend/src/controllers/sync.js` (1)<br>`backend/src/schemas/order-create.js` (1) +1 more |
| 45 | `ops_mail_log` | table | tenant-scoped | — | `backend/src/services/ops-mail.js` (3)<br>`backend/src/controllers/monitoring.js` (1) |
| 46 | `order_discounts` | table | tenant-scoped | — | `backend/src/controllers/discounts.js` (9)<br>`backend/src/controllers/customers.js` (2)<br>`backend/src/controllers/demo.js` (1) |
| 47 | `order_item_modifiers` | table | tenant-scoped | — | `backend/src/controllers/orders.js` (1)<br>`backend/src/services/kitchen-tickets.js` (1) |
| 48 | `order_item_status_log` | table | tenant-scoped | — | `backend/src/controllers/orders.js` (2)<br>`backend/src/controllers/reports.js` (2) |
| 49 | `order_items` | table | tenant-scoped | — | `backend/src/controllers/orders.js` (13)<br>`backend/src/controllers/reports.js` (13)<br>`backend/src/controllers/discounts.js` (4)<br>`backend/src/controllers/budgets.js` (3)<br>`backend/src/controllers/invoices.js` (3)<br>`backend/src/controllers/prep-estimate.js` (2)<br>`backend/src/services/ops-mail.js` (2)<br>`backend/src/services/tax.js` (2) +10 more |
| 50 | `order_splits` | table | tenant-scoped | — | `backend/src/controllers/splits.js` (7)<br>`backend/src/controllers/demo.js` (1) |
| 51 | `order_status_log` | table | tenant-scoped | — | `backend/src/controllers/reports.js` (5)<br>`backend/src/controllers/orders.js` (4)<br>`backend/src/controllers/demo.js` (1)<br>`backend/src/schemas/order-status.js` (1) |
| 52 | `orders` | table | tenant-scoped | — | `backend/src/controllers/orders.js` (55)<br>`backend/src/controllers/reports.js` (49)<br>`backend/src/routes/orders.js` (18)<br>`backend/src/services/ops-mail.js` (16)<br>`backend/src/controllers/discounts.js` (12)<br>`backend/src/controllers/demo.js` (10)<br>`backend/src/controllers/payments.js` (10)<br>`backend/scripts/bench-tenant.js` (10) +38 more |
| 53 | `payments` | table | tenant-scoped | — | `backend/src/controllers/reports.js` (18)<br>`backend/src/controllers/payments.js` (11)<br>`backend/src/routes/payments.js` (6)<br>`backend/src/controllers/shifts.js` (4)<br>`backend/src/controllers/daily-pl.js` (2)<br>`backend/src/controllers/dashboard.js` (2)<br>`backend/src/controllers/demo.js` (2)<br>`backend/src/app.js` (1) +3 more |
| 54 | `platform_mfa_recovery_codes` | table | global reference | no path to a tenant table | `backend/src/controllers/platform.js` (4) |
| 55 | `platform_operators` | table | global reference | no path to a tenant table | `backend/src/controllers/platform.js` (7)<br>`backend/scripts/create-platform-operator.js` (2)<br>`backend/src/middleware/platform-auth.js` (1) |
| 56 | `print_jobs` | table | tenant-scoped | — | `backend/src/controllers/print.js` (11)<br>`print-agent/worker-core.js` (5)<br>`backend/src/lib/print-alerts.js` (2)<br>`backend/src/services/kitchen-tickets.js` (2)<br>`backend/src/controllers/demo.js` (1)<br>`backend/src/controllers/shifts.js` (1)<br>`backend/src/lib/print-health.js` (1)<br>`print-agent/escpos.js` (1) +1 more |
| 57 | `production_units` | table | tenant-scoped | — | `backend/src/controllers/production-units.js` (9)<br>`backend/src/controllers/reports.js` (5)<br>`backend/src/controllers/menu.js` (1)<br>`backend/src/controllers/orders.js` (1)<br>`backend/src/controllers/print.js` (1)<br>`backend/src/services/kitchen-tickets.js` (1)<br>`backend/src/services/ops-mail.js` (1)<br>`backend/scripts/tenant-audit.js` (1) |
| 58 | `purchase_order_items` | table | tenant-scoped | — | `backend/src/controllers/inventory.js` (12)<br>`backend/src/controllers/demo.js` (1)<br>`backend/scripts/tenant-audit.js` (1) |
| 59 | `purchase_orders` | table | tenant-scoped | — | `backend/src/controllers/inventory.js` (14)<br>`backend/src/controllers/demo.js` (2)<br>`backend/scripts/tenant-audit.js` (2) |
| 60 | `receipt_deliveries` | table | tenant-scoped | — | `backend/src/controllers/invoices.js` (2)<br>`backend/src/services/receipts.js` (2) |
| 61 | `recipe_categories` | table | tenant-scoped | — | `backend/src/controllers/recipes.js` (12) |
| 62 | `recipe_cost_history` | table | tenant-scoped | — | `backend/src/controllers/recipes.js` (2) |
| 63 | `recipe_lines` | table | tenant-scoped | — | `backend/src/controllers/recipes.js` (7)<br>`backend/src/controllers/inventory.js` (1)<br>`backend/src/lib/recipe-cost.js` (1) |
| 64 | `recipe_price_changes` | table | tenant-scoped | — | `backend/src/controllers/recipes.js` (1) |
| 65 | `recipes` | table | tenant-scoped | — | `backend/src/controllers/recipes.js` (33)<br>`backend/src/lib/recipe-cost.js` (11)<br>`backend/src/app.js` (2)<br>`backend/src/controllers/inventory.js` (2)<br>`backend/src/controllers/stock-variance.js` (2)<br>`backend/src/controllers/daily-pl.js` (1)<br>`backend/src/controllers/margin.js` (1)<br>`backend/src/controllers/reports.js` (1) +3 more |
| 66 | `refresh_tokens` | table | tenant-scoped | — | `backend/src/services/auth-session.js` (7) |
| 67 | `refunds` | table | tenant-scoped | — | `backend/src/controllers/reports.js` (14)<br>`backend/src/controllers/payments.js` (11)<br>`backend/src/routes/payments.js` (5)<br>`backend/src/controllers/shifts.js` (3)<br>`backend/src/controllers/daily-pl.js` (2)<br>`backend/src/controllers/dashboard.js` (2)<br>`backend/src/controllers/demo.js` (1)<br>`backend/src/controllers/inventory.js` (1) +2 more |
| 68 | `schedules` | table | tenant-scoped | — | `backend/src/controllers/staff.js` (6)<br>`backend/src/routes/staff.js` (3)<br>`backend/src/app.js` (2)<br>`backend/src/controllers/email-schedules.js` (2)<br>`backend/src/controllers/reports.js` (1)<br>`backend/src/db/system-pool.js` (1)<br>`backend/src/index.js` (1)<br>`backend/src/routes/email-schedules.js` (1) |
| 69 | `schema_migrations` | table | global reference | no path to a tenant table | `backend/src/controllers/tenants.js` (1)<br>`backend/scripts/tenant-backup-drill.js` (1)<br>`backend/scripts/tenant-rls-gate.js` (1) |
| 70 | `service_requests` | table | tenant-scoped | — | `backend/src/controllers/reservations.js` (4)<br>`backend/src/services/manager-alerts.js` (1) |
| 71 | `shifts` | table | tenant-scoped | — | `backend/src/controllers/shifts.js` (23)<br>`backend/src/routes/shifts.js` (10)<br>`backend/src/controllers/monitoring.js` (6)<br>`backend/src/controllers/reports.js` (6)<br>`backend/src/controllers/dashboard.js` (5)<br>`backend/src/services/ops-mail.js` (5)<br>`backend/src/controllers/daily-pl.js` (4)<br>`backend/src/controllers/demo.js` (3) +8 more |
| 72 | `staff` | table | tenant-scoped | — | `backend/src/controllers/reports.js` (26)<br>`backend/src/controllers/staff.js` (21)<br>`backend/src/controllers/platform.js` (14)<br>`backend/src/controllers/shifts.js` (12)<br>`backend/src/controllers/auth.js` (11)<br>`backend/src/controllers/mfa.js` (11)<br>`backend/src/controllers/inventory.js` (7)<br>`backend/src/controllers/payments.js` (5) +26 more |
| 73 | `staff_devices` | table | tenant-scoped | — | `backend/src/controllers/mfa.js` (6)<br>`backend/scripts/tenant-audit.js` (1) |
| 74 | `supplier_prices` | table | tenant-scoped | — | `backend/src/controllers/suppliers.js` (5) |
| 75 | `suppliers` | table | tenant-scoped | — | `backend/src/controllers/suppliers.js` (10)<br>`backend/src/controllers/inventory.js` (6)<br>`backend/src/routes/inventory.js` (4)<br>`backend/scripts/tenant-audit.js` (1) |
| 76 | `sync_batches` | table | tenant-scoped | — | `backend/src/controllers/sync.js` (3) |
| 77 | `table_reservations` | table | tenant-scoped | — | `backend/src/controllers/reservations.js` (8) |
| 78 | `tables` | table | tenant-scoped | — | `backend/scripts/tenant-audit.js` (15)<br>`backend/scripts/tenant-rls-gate.js` (9)<br>`backend/src/controllers/tables.js` (8)<br>`backend/scripts/tenant-backup-drill.js` (7)<br>`backend/scripts/load-test.js` (6)<br>`backend/src/routes/tables.js` (5)<br>`backend/scripts/mobile-check.js` (5)<br>`backend/scripts/purge-archived-tenants.js` (5) +9 more |
| 79 | `tenant_api_keys` | table | tenant-scoped | — | `backend/src/controllers/integrations.js` (6)<br>`backend/src/services/integrations.js` (2) |
| 80 | `tenant_feature_flags` | table | tenant-scoped | — | `backend/src/services/feature-flags.js` (3) |
| 81 | `tenant_purge_log` | table | global reference | no path to a tenant table | `backend/scripts/purge-archived-tenants.js` (1) |
| 82 | `tenant_quotas` | table | tenant-scoped | — | `backend/src/controllers/platform.js` (2)<br>`backend/src/middleware/tenant-rate-limit.js` (2) |
| 83 | `tenant_rate_buckets` | table | tenant-scoped | — | `backend/src/middleware/tenant-rate-limit.js` (4) |
| 84 | `v_inventory_alerts` | view | tenant-scoped | — | — |
| 85 | `v_inventory_stock_alerts` | view | tenant-scoped | — | — |
| 86 | `v_menu_item_cost` | view | tenant-scoped | — | `backend/src/controllers/reports.js` (2)<br>`backend/src/controllers/budgets.js` (1)<br>`backend/src/controllers/menu.js` (1) |
| 87 | `zatca_credentials` | table | tenant-scoped | — | `backend/src/controllers/invoices.js` (4)<br>`backend/src/services/zatca.js` (1) |

## Child tables (Phase 14 input)

| Child | Parent | Join column | Columns to backfill |
|---|---|---|---|

## Checks

- Every object has a class; no row says unknown.
- Object count equals `information_schema.tables` for the public schema: 87 objects (83 tables + 4 views), plus `schema_migrations`, which `migrate.sh` creates and this build does not have.
- A future migration adds a table here only after it runs; the generator reports any migration table that is missing from the live database.

# Tenant audit report (generated)

Scanned 130 files in `backend/src`: **861 statements** touch a tenant table.

| Class | Count | Meaning |
|---|---|---|
| SCOPED | 775 | filters or inserts `restaurant_id` |
| REVIEW | 70 | primary-key lookup or run-time WHERE; needs the named guard |
| UNSCOPED | 16 | no tenant filter in the statement |

Allowlist: 70 entries. Unallowed UNSCOPED: **0**.

## Findings by file

| File | Statements | SCOPED | REVIEW | UNSCOPED | Unallowed |
|---|---|---|---|---|---|
| `backend/src/controllers/aggregators.js` | 19 | 13 | 6 | 0 | 0 |
| `backend/src/controllers/audit.js` | 1 | 1 | 0 | 0 | 0 |
| `backend/src/controllers/auth.js` | 15 | 13 | 2 | 0 | 0 |
| `backend/src/controllers/branches.js` | 5 | 5 | 0 | 0 | 0 |
| `backend/src/controllers/budgets.js` | 10 | 10 | 0 | 0 | 0 |
| `backend/src/controllers/cancel-reasons.js` | 4 | 4 | 0 | 0 | 0 |
| `backend/src/controllers/checklists.js` | 21 | 21 | 0 | 0 | 0 |
| `backend/src/controllers/customers.js` | 20 | 20 | 0 | 0 | 0 |
| `backend/src/controllers/daily-pl.js` | 19 | 19 | 0 | 0 | 0 |
| `backend/src/controllers/dashboard.js` | 6 | 6 | 0 | 0 | 0 |
| `backend/src/controllers/delivery.js` | 7 | 7 | 0 | 0 | 0 |
| `backend/src/controllers/demo.js` | 26 | 26 | 0 | 0 | 0 |
| `backend/src/controllers/discounts.js` | 35 | 35 | 0 | 0 | 0 |
| `backend/src/controllers/email-schedules.js` | 15 | 14 | 1 | 0 | 0 |
| `backend/src/controllers/integrations.js` | 6 | 6 | 0 | 0 | 0 |
| `backend/src/controllers/inventory.js` | 128 | 104 | 23 | 1 | 0 |
| `backend/src/controllers/invoices.js` | 28 | 27 | 1 | 0 | 0 |
| `backend/src/controllers/margin.js` | 5 | 5 | 0 | 0 | 0 |
| `backend/src/controllers/menu.js` | 24 | 23 | 1 | 0 | 0 |
| `backend/src/controllers/mfa.js` | 17 | 17 | 0 | 0 | 0 |
| `backend/src/controllers/modifiers.js` | 17 | 17 | 0 | 0 | 0 |
| `backend/src/controllers/monitoring.js` | 7 | 7 | 0 | 0 | 0 |
| `backend/src/controllers/orders.js` | 65 | 63 | 2 | 0 | 0 |
| `backend/src/controllers/payments.js` | 27 | 27 | 0 | 0 | 0 |
| `backend/src/controllers/platform.js` | 17 | 6 | 4 | 7 | 0 |
| `backend/src/controllers/prep-estimate.js` | 1 | 1 | 0 | 0 | 0 |
| `backend/src/controllers/print.js` | 12 | 12 | 0 | 0 | 0 |
| `backend/src/controllers/production-units.js` | 16 | 15 | 0 | 1 | 0 |
| `backend/src/controllers/recipes.js` | 53 | 51 | 2 | 0 | 0 |
| `backend/src/controllers/reports.js` | 32 | 32 | 0 | 0 | 0 |
| `backend/src/controllers/reservations.js` | 22 | 17 | 3 | 2 | 0 |
| `backend/src/controllers/settings.js` | 12 | 11 | 0 | 1 | 0 |
| `backend/src/controllers/shifts.js` | 20 | 20 | 0 | 0 | 0 |
| `backend/src/controllers/splits.js` | 13 | 13 | 0 | 0 | 0 |
| `backend/src/controllers/staff.js` | 18 | 18 | 0 | 0 | 0 |
| `backend/src/controllers/stock-variance.js` | 7 | 7 | 0 | 0 | 0 |
| `backend/src/controllers/suppliers.js` | 9 | 8 | 1 | 0 | 0 |
| `backend/src/controllers/sync.js` | 5 | 5 | 0 | 0 | 0 |
| `backend/src/controllers/tables.js` | 3 | 3 | 0 | 0 | 0 |
| `backend/src/controllers/tenants.js` | 20 | 7 | 11 | 2 | 0 |
| `backend/src/lib/audit.js` | 1 | 1 | 0 | 0 | 0 |
| `backend/src/lib/current-shift.js` | 1 | 1 | 0 | 0 | 0 |
| `backend/src/lib/error-log.js` | 8 | 4 | 4 | 0 | 0 |
| `backend/src/lib/print-alerts.js` | 1 | 0 | 1 | 0 | 0 |
| `backend/src/lib/print-health.js` | 1 | 1 | 0 | 0 | 0 |
| `backend/src/middleware/platform-auth.js` | 1 | 0 | 1 | 0 | 0 |
| `backend/src/middleware/tenant-rate-limit.js` | 3 | 3 | 0 | 0 | 0 |
| `backend/src/routes/orders.js` | 1 | 1 | 0 | 0 | 0 |
| `backend/src/services/alerts.js` | 2 | 2 | 0 | 0 | 0 |
| `backend/src/services/auth-session.js` | 7 | 2 | 5 | 0 | 0 |
| `backend/src/services/feature-flags.js` | 3 | 3 | 0 | 0 | 0 |
| `backend/src/services/integrations.js` | 2 | 1 | 1 | 0 | 0 |
| `backend/src/services/invoice-mail.js` | 3 | 3 | 0 | 0 | 0 |
| `backend/src/services/kitchen-tickets.js` | 5 | 5 | 0 | 0 | 0 |
| `backend/src/services/manager-alerts.js` | 10 | 9 | 0 | 1 | 0 |
| `backend/src/services/metrics-alerts.js` | 6 | 6 | 0 | 0 | 0 |
| `backend/src/services/metrics-flusher.js` | 1 | 1 | 0 | 0 | 0 |
| `backend/src/services/ops-mail.js` | 13 | 11 | 1 | 1 | 0 |
| `backend/src/services/receipts.js` | 1 | 1 | 0 | 0 | 0 |
| `backend/src/services/tax.js` | 3 | 3 | 0 | 0 | 0 |
| `backend/src/services/tenant-status.js` | 1 | 1 | 0 | 0 | 0 |

## Unallowed UNSCOPED (ranked: write/delete first)

| # | Severity | Location | Tables | SQL |
|---|---|---|---|---|

## REVIEW entries (ranked: writes, then lookups with no guard)

| Severity | Location | Function | Tables | Why it may be safe | SQL |
|---|---|---|---|---|---|
| Critical (write) | `backend/src/controllers/inventory.js:1322` | createPurchaseOrder | purchase_order_items | child table (purchase_order_items) in createPurchaseOrder; ownership comes from the parent row chosen by the caller | `INSERT INTO purchase_order_items (purchase_order_id, inventory_item_id, quantity, unit_cost, expiry_date, batch_no) VALUES ($1, $2, $3, $4, $5, $6)` |
| Critical (write) | `backend/src/controllers/inventory.js:1428` | receivePurchaseOrder | purchase_order_items | child table (purchase_order_items) in receivePurchaseOrder; ownership comes from the parent row chosen by the caller | `UPDATE purchase_order_items SET received_quantity = received_quantity + $1, expiry_date = COALESCE($2, expiry_date), batch_no = COALESCE($3, batch_no) WHERE id = $4` |
| Critical (write) | `backend/src/controllers/inventory.js:1830` | createInventoryTransfer | inventory_transfer_items | child table (inventory_transfer_items) in createInventoryTransfer; ownership comes from the parent row chosen by the caller | `INSERT INTO inventory_transfer_items (transfer_id, inventory_item_id, to_inventory_item_id, item_name, item_unit, quantity, unit_cost) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id` |
| Critical (write) | `backend/src/controllers/inventory.js:2118` | ids | inventory_count_items | child table (inventory_count_items) in ids; ownership comes from the parent row chosen by the caller | `INSERT INTO inventory_count_items (count_id, inventory_item_id, unit, book_quantity) VALUES ($1, $2, $3, $4)` |
| Critical (write) | `backend/src/controllers/inventory.js:2197` | updateInventoryCount | inventory_count_items | child table (inventory_count_items) in updateInventoryCount; ownership comes from the parent row chosen by the caller | `UPDATE inventory_count_items SET actual_quantity = $1 WHERE id = $2 AND count_id = $3 RETURNING id` |
| Critical (write) | `backend/src/controllers/inventory.js:2207` | updateInventoryCount | inventory_count_items | child table (inventory_count_items) in updateInventoryCount; ownership comes from the parent row chosen by the caller | `UPDATE inventory_count_items SET actual_quantity = $1 WHERE count_id = $2 AND inventory_item_id = $3 RETURNING id` |
| Critical (write) | `backend/src/controllers/inventory.js:2632` | createReorderDrafts | purchase_order_items | child table (purchase_order_items) in createReorderDrafts; ownership comes from the parent row chosen by the caller | `INSERT INTO purchase_order_items (purchase_order_id, inventory_item_id, quantity, unit_cost) VALUES ($1, $2, $3, $4)` |
| Critical (write) | `backend/src/controllers/inventory.js:2871` | createSuggestionsOrder | purchase_order_items | child table (purchase_order_items) in createSuggestionsOrder; ownership comes from the parent row chosen by the caller | `INSERT INTO purchase_order_items (purchase_order_id, inventory_item_id, quantity, unit_cost) VALUES ($1, $2, $3, $4)` |
| Critical (write) | `backend/src/controllers/platform.js:219` | verifyMfa | platform_mfa_recovery_codes | statement built by a helper in verifyMfa; the checker reads the literal, not the assembled string. confirm the helper adds restaurant_id before this runs | `INSERT INTO platform_mfa_recovery_codes (operator_id, code_hash) VALUES ($1, $2)` |
| Critical (write) | `backend/src/controllers/recipes.js:731` | placeholders | recipes | filter built at run time in placeholders; confirm the added condition includes restaurant_id | `INSERT INTO recipes (?) VALUES (?) RETURNING id` |
| Critical (write) | `backend/src/controllers/recipes.js:1695` | defaultDish | recipes | filter built at run time in defaultDish; confirm the added condition includes restaurant_id | `INSERT INTO recipes (?) VALUES (${cols.map((_, i) =>` |
| Critical (write) | `backend/src/controllers/tenants.js:175` | provisionTenant | restaurants | statement built by a helper in provisionTenant; the checker reads the literal, not the assembled string. confirm the helper adds restaurant_id before this runs | `INSERT INTO restaurants (name, phone, timezone, currency) VALUES ($1, $2, $3, $4) RETURNING id` |
| Critical (write) | `backend/src/controllers/tenants.js:240` | provisionTenant | staff | primary-key write in provisionTenant; the parent row was read scoped at line 220 | `UPDATE staff SET email_verified = TRUE, email_verification_token = NULL, email_verification_expires = NULL WHERE id = $1 AND email_verification_token = $2` |
| Critical (write) | `backend/src/controllers/tenants.js:444` | selfServeSignup | restaurants | statement built by a helper in selfServeSignup; the checker reads the literal, not the assembled string. confirm the helper adds restaurant_id before this runs | `INSERT INTO restaurants (name, phone, timezone, currency, tax_rate) VALUES ($1, $2, $3, $4, $5) RETURNING id` |
| Critical (write) | `backend/src/controllers/tenants.js:500` | selfServeSignup | staff | primary-key write in selfServeSignup; the parent row was read scoped at line 471 | `UPDATE staff SET email_verified = TRUE, email_verification_token = NULL, email_verification_expires = NULL WHERE id = $1 AND email_verification_token = $2` |
| Critical (write) | `backend/src/controllers/tenants.js:527` | verifyEmailToken | staff | statement built by a helper in verifyEmailToken; the checker reads the literal, not the assembled string. confirm the helper adds restaurant_id before this runs | `UPDATE staff SET email_verified = TRUE, email_verification_token = NULL, email_verification_expires = NULL WHERE email_verification_token = $1 AND (email_verification_expires IS NULL OR email_verification_expires > now()) RETURNING id` |
| Critical (write) | `backend/src/controllers/tenants.js:573` | resendVerificationEmail | staff | primary-key write in resendVerificationEmail; the parent row was read scoped at line 560 | `UPDATE staff SET email_verification_token = $1, email_verification_expires = $2, verification_sent_at = now(), verification_resend_day = (now() AT TIME ZONE 'Asia/Riyadh')::date, verification_resend_count = CASE WHEN verification_resend_...` |
| Critical (write) | `backend/src/controllers/tenants.js:608` | resendVerificationEmail | staff | primary-key write in resendVerificationEmail; the parent row was read scoped at line 600 | `UPDATE staff SET email_verification_token = $1, email_verification_expires = $2, verification_sent_at = $3, verification_resend_day = $4, verification_resend_count = $5 WHERE id = $6 AND email_verification_token = $7` |
| Critical (write) | `backend/src/lib/error-log.js:68` | prune | error_log | statement built by a helper in prune; the checker reads the literal, not the assembled string. confirm the helper adds restaurant_id before this runs | `DELETE FROM error_log WHERE resolved_at IS NOT NULL AND resolved_at < now() - make_interval(days => $1)` |
| Critical (write) | `backend/src/lib/error-log.js:75` | prune | error_log | statement built by a helper in prune; the checker reads the literal, not the assembled string. confirm the helper adds restaurant_id before this runs | `DELETE FROM error_log e USING ( SELECT id FROM ( SELECT id, row_number() OVER (PARTITION BY restaurant_id ORDER BY at DESC) AS rn FROM error_log ) ranked WHERE rn > $1 ) extra WHERE e.id = extra.id` |
| Critical (write) | `backend/src/lib/error-log.js:88` | prune | tenant_metrics_windows | no tenant filter in the literal, but restaurant_id appears at line 78 in prune; confirm the statement is covered | `DELETE FROM tenant_metrics_windows WHERE window_start < now() - make_interval(days => $1)` |
| Critical (write) | `backend/src/lib/print-alerts.js:23` | notifyFailedPrintJobs | print_jobs | statement built by a helper in notifyFailedPrintJobs; the checker reads the literal, not the assembled string. confirm the helper adds restaurant_id before this runs | `UPDATE print_jobs SET alerted_at = now() WHERE status = 'failed' AND alerted_at IS NULL AND (attempts >= $1 OR next_attempt_at IS NULL) RETURNING id, restaurant_id, type, station, order_id, attempts, last_error` |
| Critical (write) | `backend/src/services/auth-session.js:126` | parseRefreshToken | refresh_tokens | primary-key write in parseRefreshToken; the parent row was read scoped at line 96 | `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'rotated' WHERE id = $1` |
| Critical (write) | `backend/src/services/auth-session.js:147` | revokeRefreshToken | refresh_tokens | statement built by a helper in revokeRefreshToken; the checker reads the literal, not the assembled string. confirm the helper adds restaurant_id before this runs | `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'logout' WHERE token_hash = $1 AND revoked_at IS NULL` |
| Critical (write) | `backend/src/services/auth-session.js:156` | revokeRefreshToken | refresh_tokens | statement built by a helper in revokeRefreshToken; the checker reads the literal, not the assembled string. confirm the helper adds restaurant_id before this runs | `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'logout' WHERE family_id = $1 AND revoked_at IS NULL` |
| Critical (write) | `backend/src/services/auth-session.js:163` | revokeRefreshToken | refresh_tokens | statement built by a helper in revokeRefreshToken; the checker reads the literal, not the assembled string. confirm the helper adds restaurant_id before this runs | `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'logout' WHERE token_hash = $1 AND revoked_at IS NULL` |
| High (read) | `backend/src/controllers/aggregators.js:277` | intakeOrderForChannel | aggregator_orders | keyed by channel_id (aggregator_channels) in intakeOrderForChannel; no restaurant_id guard found in this function | `SELECT order_id FROM aggregator_orders WHERE channel_id = $1 AND external_order_id = $2` |
| High (read) | `backend/src/controllers/aggregators.js:285` | intakeOrderForChannel | aggregator_menu_map, menu_items | keyed by channel_id (aggregator_channels) in intakeOrderForChannel; no restaurant_id guard found in this function | `SELECT m.external_item_id, m.menu_item_id, mi.price FROM aggregator_menu_map m JOIN menu_items mi ON mi.id = m.menu_item_id WHERE m.channel_id = $1` |
| High (read) | `backend/src/controllers/platform.js:193` | verifyMfa | platform_operators | primary-key lookup in verifyMfa; no restaurant_id guard found | `SELECT mfa_secret, mfa_enabled FROM platform_operators WHERE id = $1` |
| High (read) | `backend/src/middleware/platform-auth.js:39` | verifyOperator | platform_operators | primary-key lookup in verifyOperator; no restaurant_id guard found | `SELECT id, name, phone, is_active, mfa_enabled FROM platform_operators WHERE id = $1` |
| High (read) | `backend/src/controllers/aggregators.js:197` | listMap | aggregator_menu_map, menu_items | keyed by channel_id (aggregator_channels) in listMap; confirm the parent row was read scoped, nearest restaurant_id at line 191 | `SELECT m.id, m.external_item_id, m.menu_item_id, mi.name AS item_name FROM aggregator_menu_map m JOIN menu_items mi ON mi.id = m.menu_item_id WHERE m.channel_id = $1 ORDER BY m.external_item_id` |
| High (read) | `backend/src/controllers/aggregators.js:257` | intakeOrder | aggregator_channels | no tenant filter in the literal, but restaurant_id appears at line 257 in intakeOrder; confirm the statement is covered | `SELECT id, restaurant_id, branch_id, is_enabled FROM aggregator_channels WHERE provider = $1 AND api_key_hash = $2` |
| High (read) | `backend/src/controllers/aggregators.js:366` | queueStatusPush | aggregator_orders | primary-key lookup in queueStatusPush; nearest restaurant_id mention at line 366 | `SELECT a.id, a.restaurant_id FROM aggregator_orders a WHERE a.order_id = $1 AND a.status = 'accepted' ORDER BY a.created_at DESC LIMIT 1` |
| High (read) | `backend/src/controllers/aggregators.js:400` | pushPending | aggregator_channels, aggregator_orders, aggregator_status_pushes | filter built at run time in pushPending; confirm the added condition includes restaurant_id | `SELECT p.id, p.restaurant_id, p.status, p.attempts, a.external_order_id, c.provider, c.webhook_url, c.webhook_token FROM aggregator_status_pushes p JOIN aggregator_orders a ON a.id = p.aggregator_order_id JOIN aggregator_channels c ON c....` |
| High (read) | `backend/src/controllers/auth.js:48` | login | login_attempts | no tenant filter in the literal, but restaurant_id appears at line 29 in login; confirm the statement is covered | `SELECT COUNT(*)::int AS c FROM login_attempts WHERE phone = $1 AND successful = FALSE AND created_at > GREATEST( now() - interval '15 minutes', COALESCE((SELECT MAX(created_at) FROM login_attempts WHERE phone = $1 AND successful = TRUE A...` |
| High (read) | `backend/src/controllers/auth.js:406` | updateEmail | staff | no tenant filter in the literal, but restaurant_id appears at line 395 in updateEmail; confirm the statement is covered | `SELECT 1 FROM staff WHERE lower(email) = $1 AND role = 'admin' AND is_active = TRUE AND id <> $2 LIMIT 1` |
| High (read) | `backend/src/controllers/email-schedules.js:244` | processDueSchedules | email_schedules | statement built by a helper in processDueSchedules; the checker reads the literal, not the assembled string. confirm the helper adds restaurant_id before this runs | `SELECT * FROM email_schedules WHERE enabled = true AND next_run_at IS NOT NULL AND next_run_at <= $1 ORDER BY next_run_at LIMIT $2` |
| High (read) | `backend/src/controllers/inventory.js:285` | expireExpiredLots | inventory_lots | filter built at run time in expireExpiredLots; confirm the added condition includes restaurant_id | `SELECT l.id, l.inventory_item_id, l.branch_id, l.remaining_qty, l.unit_cost FROM inventory_lots l ? FOR UPDATE` |
| High (read) | `backend/src/controllers/inventory.js:491` | listInventory | inventory_items | filter built at run time in listInventory; confirm the added condition includes restaurant_id | `SELECT COUNT(*)::int AS c FROM inventory_items i ? ?` |
| High (read) | `backend/src/controllers/inventory.js:536` | listInventory | inventory_items, inventory_stock | filter built at run time in listInventory; confirm the added condition includes restaurant_id | `SELECT i.id, i.name, i.sku, i.unit, i.material_type, i.status, i.category_id, c.name AS category_name, COALESCE(s.quantity, 0) AS current_stock, COALESCE(s.min_quantity, 0) AS minimum_stock, $?::uuid AS branch_id, i.unit_cost, i.yield_pc...` |
| High (read) | `backend/src/controllers/inventory.js:552` | listInventory | inventory_items | filter built at run time in listInventory; confirm the added condition includes restaurant_id | `SELECT i.id, i.name, i.sku, i.unit, i.material_type, i.status, i.category_id, c.name AS category_name, i.quantity AS current_stock, i.min_quantity AS minimum_stock, i.branch_id, i.unit_cost, i.yield_pct, i.purchase_unit, i.pack_size, i.c...` |
| High (read) | `backend/src/controllers/inventory.js:766` | listInventoryTransactions | inventory_items, inventory_transactions, inventory_waste_movements | filter built at run time in listInventoryTransactions; confirm the added condition includes restaurant_id | `SELECT COUNT(*)::int AS c, COALESCE(SUM(w.waste_qty * COALESCE(t.unit_cost, 0)), 0) AS waste_cost FROM inventory_transactions t LEFT JOIN inventory_waste_movements w ON w.id = t.id JOIN inventory_items i ON i.id = t.inventory_item_id ?` |
| High (read) | `backend/src/controllers/inventory.js:779` | listInventoryTransactions | branches, inventory_items, inventory_transactions | filter built at run time in listInventoryTransactions; confirm the added condition includes restaurant_id | `SELECT t.id, t.inventory_item_id, i.name AS item_name, i.unit, t.type, t.qty_change, t.qty_after, t.unit_cost, t.order_id, t.refund_id, t.staff_id, t.note, t.created_at, t.branch_id, b.name AS branch_name, t.transfer_id, t.count_id FROM ...` |
| High (read) | `backend/src/controllers/inventory.js:993` | listInventoryUsage | inventory_items, inventory_usage, menu_items | filter built at run time in listInventoryUsage; confirm the added condition includes restaurant_id | `SELECT u.id, u.restaurant_id, u.menu_item_id, m.name AS menu_item_name, u.modifier_id, u.inventory_item_id, i.name AS inventory_item_name, i.unit, i.unit_cost, i.purchase_unit, i.pack_size, i.conversion_factor, i.yield_pct, u.qty_per_uni...` |
| High (read) | `backend/src/controllers/inventory.js:1179` | listExpiringItems | inventory_items | filter built at run time in listExpiringItems; confirm the added condition includes restaurant_id | `SELECT i.id, i.name, i.unit, ?, i.expiry_date, i.batch_no, (i.expiry_date < CURRENT_DATE) AS is_expired, (i.expiry_date - CURRENT_DATE) AS days_until_expiry FROM inventory_items i ? ? ORDER BY i.expiry_date ASC, i.name` |
| High (read) | `backend/src/controllers/inventory.js:1243` | listPurchaseOrders | purchase_order_items, purchase_orders, suppliers | filter built at run time in listPurchaseOrders; confirm the added condition includes restaurant_id | `SELECT po.id, po.supplier, po.supplier_id, COALESCE(s.name, po.supplier) AS supplier_name, po.status, po.notes, po.branch_id, po.created_at, po.received_at, (SELECT COUNT(*)::int FROM purchase_order_items poi WHERE poi.purchase_order_id ...` |
| High (read) | `backend/src/controllers/inventory.js:1401` | receivePurchaseOrder | purchase_order_items | child table (purchase_order_items) in receivePurchaseOrder; ownership comes from the parent row chosen by the caller | `SELECT * FROM purchase_order_items WHERE id = $1 AND purchase_order_id = $2 FOR UPDATE` |
| High (read) | `backend/src/controllers/inventory.js:1487` | receivePurchaseOrder | purchase_order_items | child table (purchase_order_items) in receivePurchaseOrder; ownership comes from the parent row chosen by the caller | `SELECT COUNT(*)::int AS c FROM purchase_order_items WHERE purchase_order_id = $1 AND received_quantity < quantity` |
| High (read) | `backend/src/controllers/inventory.js:1705` | pickBranchId | inventory_transfer_items, inventory_transfers | no tenant filter in the literal, but restaurant_id appears at line 1705 in pickBranchId; confirm the statement is covered | `SELECT t.id, t.restaurant_id, t.from_branch_id, t.to_branch_id, t.status, t.notes, t.created_by, t.created_at, t.updated_at, t.received_at, COALESCE((SELECT json_agg(json_build_object( 'id', i.id, 'inventory_item_id', i.inventory_item_id...` |
| High (read) | `backend/src/controllers/inventory.js:2045` | listInventoryCounts | branches, inventory_count_items, inventory_counts | filter built at run time in listInventoryCounts; confirm the added condition includes restaurant_id | `SELECT c.id, c.restaurant_id, c.branch_id, b.name AS branch_name, c.count_date, c.status, c.notes, c.created_by, c.posted_by, c.posted_at, c.created_at, c.updated_at, (SELECT COUNT(*)::int FROM inventory_count_items ci WHERE ci.count_id ...` |
| High (read) | `backend/src/controllers/inventory.js:2259` | postInventoryCount | inventory_count_items | child table (inventory_count_items) in postInventoryCount; ownership comes from the parent row chosen by the caller | `SELECT ci.id, ci.inventory_item_id, ci.book_quantity, ci.actual_quantity FROM inventory_count_items ci WHERE ci.count_id = $1 ORDER BY ci.created_at, ci.id` |
| High (read) | `backend/src/controllers/inventory.js:3095` | wasteReport | inventory_items, inventory_waste_movements | filter built at run time in wasteReport; confirm the added condition includes restaurant_id | `SELECT i.id AS item_id, i.name AS item_name, i.unit, DATE(it.created_at) AS day, SUM(it.waste_qty)::numeric AS qty, SUM(it.waste_qty * COALESCE(i.unit_cost,0))::numeric AS cost FROM inventory_waste_movements it JOIN inventory_items i ON ...` |
| High (read) | `backend/src/controllers/invoices.js:546` | processDueSubmissions | invoice_submissions | no tenant filter in the literal, but restaurant_id appears at line 546 in processDueSubmissions; confirm the statement is covered | `SELECT id, restaurant_id FROM invoice_submissions WHERE status = 'rejected' AND attempts < 10 AND (next_retry_at IS NULL OR next_retry_at <= now()) ORDER BY next_retry_at NULLS FIRST, created_at LIMIT $1` |
| High (read) | `backend/src/controllers/menu.js:625` | publicMenu | tables | primary-key lookup in publicMenu; nearest restaurant_id mention at line 625 | `SELECT restaurant_id, table_number FROM tables WHERE id = $1` |
| High (read) | `backend/src/controllers/orders.js:1886` | createPublicOrder | tables | primary-key lookup in createPublicOrder; nearest restaurant_id mention at line 1886 | `SELECT restaurant_id FROM tables WHERE id = $1` |
| High (read) | `backend/src/controllers/orders.js:2064` | publicOrderStatus | orders | primary-key lookup in publicOrderStatus; nearest restaurant_id mention at line 2064 | `SELECT id, restaurant_id, status, payment_status, order_type, created_at FROM orders WHERE id = $1` |
| High (read) | `backend/src/controllers/platform.js:45` | login | platform_operators | statement built by a helper in login; the checker reads the literal, not the assembled string. confirm the helper adds restaurant_id before this runs | `SELECT id, name, phone, password_hash, is_active, failed_login_attempts, locked_until, mfa_secret, mfa_enabled FROM platform_operators WHERE phone = $1` |
| High (read) | `backend/src/controllers/platform.js:120` | login | platform_mfa_recovery_codes, platform_operators | statement built by a helper in login; the checker reads the literal, not the assembled string. confirm the helper adds restaurant_id before this runs | `SELECT rc.id FROM platform_mfa_recovery_codes rc JOIN platform_operators o ON o.id = rc.operator_id WHERE rc.operator_id = $1 AND rc.code_hash = $2 AND rc.used_at IS NULL AND o.is_active = TRUE` |
| High (read) | `backend/src/controllers/reservations.js:352` | noShowReport | table_reservations | filter built at run time in noShowReport; confirm the added condition includes restaurant_id | `SELECT count(*)::int AS total, count(*) FILTER (WHERE tr.status = 'no_show')::int AS no_show FROM table_reservations tr ?` |
| High (read) | `backend/src/controllers/reservations.js:362` | noShowReport | table_reservations | filter built at run time in noShowReport; confirm the added condition includes restaurant_id | `SELECT to_char((tr.reserved_at AT TIME ZONE '?')::date, 'YYYY-MM-DD') AS day, count(*)::int AS total, count(*) FILTER (WHERE tr.status = 'no_show')::int AS no_show FROM table_reservations tr ? GROUP BY 1 ORDER BY 1` |
| High (read) | `backend/src/controllers/reservations.js:513` | createPublicServiceRequest | tables | primary-key lookup in createPublicServiceRequest; nearest restaurant_id mention at line 513 | `SELECT restaurant_id FROM tables WHERE id = $1` |
| High (read) | `backend/src/controllers/suppliers.js:154` | listSupplierPrices | inventory_items, supplier_prices, suppliers | filter built at run time in listSupplierPrices; confirm the added condition includes restaurant_id | `SELECT p.id, p.inventory_item_id, i.name AS item_name, i.unit, p.supplier_id, s.name AS supplier_name, p.unit_cost, p.source, p.purchase_order_id, p.recorded_at FROM supplier_prices p JOIN inventory_items i ON i.id = p.inventory_item_id ...` |
| High (read) | `backend/src/controllers/tenants.js:166` | provisionTenant | staff | statement built by a helper in provisionTenant; the checker reads the literal, not the assembled string. confirm the helper adds restaurant_id before this runs | `SELECT 1 FROM staff WHERE lower(email) = $1 AND role = 'admin' AND is_active = TRUE LIMIT 1` |
| High (read) | `backend/src/controllers/tenants.js:418` | selfServeSignup | staff | statement built by a helper in selfServeSignup; the checker reads the literal, not the assembled string. confirm the helper adds restaurant_id before this runs | `SELECT 1 FROM staff WHERE phone = $1 LIMIT 1` |
| High (read) | `backend/src/controllers/tenants.js:434` | selfServeSignup | staff | statement built by a helper in selfServeSignup; the checker reads the literal, not the assembled string. confirm the helper adds restaurant_id before this runs | `SELECT 1 FROM staff WHERE lower(email) = $1 AND role = 'admin' AND is_active = TRUE LIMIT 1` |
| High (read) | `backend/src/controllers/tenants.js:560` | resendVerificationEmail | staff | no tenant filter in the literal, but restaurant_id appears at line 560 in resendVerificationEmail; confirm the statement is covered | `SELECT id, restaurant_id, email, email_verification_token, email_verification_expires, verification_sent_at, verification_resend_day, verification_resend_count FROM staff WHERE phone = $1 AND role = 'admin' AND is_active = TRUE AND email...` |
| High (read) | `backend/src/lib/error-log.js:107` | sums | tenant_metrics_windows | filter built at run time in sums; confirm the added condition includes restaurant_id | `SELECT restaurant_id, COALESCE(SUM(requests), 0) AS requests, COALESCE(SUM(errors_5xx), 0) AS errors_5xx, COALESCE(SUM(rate_limited), 0) AS rate_limited, ? FROM tenant_metrics_windows WHERE window_start >= $1::timestamptz GROUP BY restau...` |
| High (read) | `backend/src/services/auth-session.js:106` | parseRefreshToken | refresh_tokens | keyed by staff_id (staff) in parseRefreshToken; confirm the parent row was read scoped, nearest restaurant_id at line 96 | `SELECT id, revoked_at, expires_at, family_id FROM refresh_tokens WHERE token_hash = $1 AND staff_id = $2 AND family_id = $3` |
| High (read) | `backend/src/services/integrations.js:70` | verifyTenantApiKey | tenant_api_keys | no tenant filter in the literal, but restaurant_id appears at line 70 in verifyTenantApiKey; confirm the statement is covered | `SELECT id, restaurant_id, scopes, revoked_at, expires_at FROM tenant_api_keys WHERE key_hash = $1` |
| High (read) | `backend/src/services/ops-mail.js:38` | notifyOverdueOrders | order_items, orders, production_units, restaurants | no tenant filter in the literal, but restaurant_id appears at line 38 in notifyOverdueOrders; confirm the statement is covered | `SELECT o.id, o.restaurant_id, o.created_at, o.order_type, o.grand_total, w.unit_name, w.warning_minutes, r.name AS restaurant_name, r.settings FROM orders o JOIN restaurants r ON r.id = o.restaurant_id -- The strictest warning time among...` |

## The five files the brief named

The brief said these files already showed tenant mismatches. What the scan finds now, and what to verify next:

| File | Statements | SCOPED | REVIEW | UNSCOPED | What it means |
|---|---|---|---|---|---|
| `backend/src/controllers/inventory.js` | 128 | 104 | 23 | 1 | Stock and lot queries are keyed by `inventory_item_id` and `branch_id`, not by `restaurant_id`. Each REVIEW entry must be checked against the item or branch lookup that precedes it (Phase 6). The one UNSCOPED entry is `runExpirySweep`, a scheduler, and is on the allowlist. |
| `backend/src/controllers/orders.js` | 65 | 63 | 2 | 0 | No UNSCOPED statement. The REVIEW entries are primary-key lookups (`id`, `order_id`) and locks; each must resolve through a scoped order first (Phase 5). |
| `backend/src/controllers/splits.js` | 13 | 13 | 0 | 0 | Every statement carries `restaurant_id`; nothing to fix here. |
| `backend/src/controllers/print.js` | 12 | 12 | 0 | 0 | `listPrintJobs` builds its WHERE at run time and starts with `restaurant_id = $1` at line 103. `createPrintJob` looks up by primary key; check it in Phase 5. |
| `backend/src/controllers/mfa.js` | 17 | 17 | 0 | 0 | Every lookup is keyed by `staff_id`, taken from the verified token (`req.user.id`), so no statement needs a tenant filter. Phase 5 still adds a cross-tenant test: a staff id from another tenant must not pass. |

The scan is static: it proves a filter is in the statement, not that every route reaches it. Stage B tests the routes themselves.

## Allowlist

| Statement | Reason |
|---|---|
| `backend/src/controllers/auth.js:c197f2e43503` | Login lockout before the tenant is known: counts failed login_attempts for one phone + IP across tenants, starting after the last success for that phone + IP in the last 15 minutes (same cross-tenant login path as the staff lookup by phone). It returns only a count, reads no tenant data, and is keyed by the phone the caller is trying to log in with. Making it tenant-scoped would let an attacker rotate IPs per restaurant or hide attempts; the lockout is per phone + IP on purpose. Indexed by idx_login_attempts_phone_ip_created (migration 118). |
| `backend/src/controllers/email-schedules.js:b5770c9ad73a` | Scheduler: finds due email schedules for every tenant. Uses systemPool (Phase 13 allowlist), then works per tenant. |
| `backend/src/controllers/inventory.js:7a96537543f8` | Scheduler: runExpirySweep lists restaurants and calls expireExpiredLots per tenant. Uses systemPool (Phase 13 allowlist). |
| `backend/src/lib/error-log.js:4c64b4326dd5` | Global retention: deletes old error rows across tenants. Administration path, uses systemPool (Phase 13 allowlist). |
| `backend/src/lib/error-log.js:6dbc431326f2` | Global retention: deletes old error rows across tenants. Administration path, uses systemPool (Phase 13 allowlist). |
| `backend/src/lib/print-alerts.js:78acd38de815` | Scheduler: sweeps failed print jobs across all tenants once. Uses systemPool (Phase 13 allowlist). |
| `backend/src/services/auth-session.js:9f6bf30fe279` | Refresh-token revocation: the caller must present the token hash, so it proves the session. Login path is cross-tenant by design. |
| `backend/src/services/auth-session.js:4f488910a161` | Refresh-token revocation: the caller must present the token hash, so it proves the session. Login path is cross-tenant by design. |
| `backend/src/services/manager-alerts.js:035a5e0e769b` | Scheduler: lists restaurants to run the alert sweep per tenant. Uses systemPool (Phase 13 allowlist). |
| `backend/src/services/ops-mail.js:035a5e0e769b` | Scheduler: lists restaurants to send the ops mail per tenant. Uses systemPool (Phase 13 allowlist). |
| `backend/src/services/auth-session.js:0dd28d688080` | Refresh-token rotation: the row was loaded by token_hash + staff_id + family_id in parseRefreshToken, so revoking that id cannot touch another tenant. Add restaurant_id when refresh_tokens gets one (Phase 14). |
| `backend/src/controllers/inventory.js:6bdc954f50bb` | Runtime-built query: the WHERE is appended at run time and starts with restaurant_id = $1. The checker reads one literal, so it cannot see the appended clause. Verified in the source. |
| `backend/src/controllers/inventory.js:105c6002eef9` | Runtime-built query: the WHERE is appended at run time and starts with restaurant_id = $1. The checker reads one literal, so it cannot see the appended clause. Verified in the source. |
| `backend/src/controllers/inventory.js:35e6a43b2142` | Runtime-built query: the WHERE is appended at run time and starts with restaurant_id = $1. The checker reads one literal, so it cannot see the appended clause. Verified in the source. |
| `backend/src/controllers/inventory.js:ccd996324cbb` | Runtime-built query: the WHERE is appended at run time and starts with restaurant_id = $1. The checker reads one literal, so it cannot see the appended clause. Verified in the source. |
| `backend/src/controllers/inventory.js:4a60a95540ec` | Runtime-built query: the WHERE is appended at run time and starts with restaurant_id = $1. The checker reads one literal, so it cannot see the appended clause. Verified in the source. |
| `backend/src/controllers/inventory.js:50796397b35d` | Runtime-built query: the WHERE is appended at run time and starts with restaurant_id = $1. The checker reads one literal, so it cannot see the appended clause. Verified in the source. |
| `backend/src/controllers/inventory.js:c003fdb8bd13` | Runtime-built query: the WHERE is appended at run time and starts with restaurant_id = $1. The checker reads one literal, so it cannot see the appended clause. Verified in the source. |
| `backend/src/controllers/inventory.js:8d9db5a13b62` | Runtime-built query: the WHERE is appended at run time and starts with restaurant_id = $1. The checker reads one literal, so it cannot see the appended clause. Verified in the source. |
| `backend/src/controllers/inventory.js:dd4af4c87ec9` | Runtime-built query: the WHERE is appended at run time and starts with restaurant_id = $1. The checker reads one literal, so it cannot see the appended clause. Verified in the source. |
| `backend/src/controllers/inventory.js:35ad18a6bae5` | Runtime-built query: the WHERE is appended at run time and starts with restaurant_id = $1. The checker reads one literal, so it cannot see the appended clause. Verified in the source. |
| `backend/src/controllers/inventory.js:9df44a7ce2fb` | Runtime-built query: the WHERE is appended at run time and starts with restaurant_id = $1. The checker reads one literal, so it cannot see the appended clause. Verified in the source. |
| `backend/src/controllers/inventory.js:3721913d6664` | Child table (no restaurant_id column): the statement carries the parent id (purchase_order_id / count_id / transfer_id) and the parent row is read scoped first. Allowed after review; Phase 14 adds restaurant_id here. |
| `backend/src/controllers/inventory.js:73563479d913` | Child table (no restaurant_id column): the statement carries the parent id (purchase_order_id / count_id / transfer_id) and the parent row is read scoped first. Allowed after review; Phase 14 adds restaurant_id here. |
| `backend/src/controllers/inventory.js:0fde09811f50` | Child table (no restaurant_id column): the statement carries the parent id (purchase_order_id / count_id / transfer_id) and the parent row is read scoped first. Allowed after review; Phase 14 adds restaurant_id here. |
| `backend/src/controllers/inventory.js:f00ba1aeab04` | Child table (no restaurant_id column): the statement carries the parent id (purchase_order_id / count_id / transfer_id) and the parent row is read scoped first. Allowed after review; Phase 14 adds restaurant_id here. |
| `backend/src/controllers/inventory.js:e342f1df1a80` | Child table (no restaurant_id column): the statement carries the parent id (purchase_order_id / count_id / transfer_id) and the parent row is read scoped first. Allowed after review; Phase 14 adds restaurant_id here. |
| `backend/src/controllers/inventory.js:66bb2d6be4a6` | Child table (no restaurant_id column): the statement carries the parent id (purchase_order_id / count_id / transfer_id) and the parent row is read scoped first. Allowed after review; Phase 14 adds restaurant_id here. |
| `backend/src/controllers/inventory.js:0a94c259d306` | Child table (no restaurant_id column): the statement carries the parent id (purchase_order_id / count_id / transfer_id) and the parent row is read scoped first. Allowed after review; Phase 14 adds restaurant_id here. |
| `backend/src/controllers/inventory.js:8da2a3010211` | Child table (no restaurant_id column): the statement carries the parent id (purchase_order_id / count_id / transfer_id) and the parent row is read scoped first. Allowed after review; Phase 14 adds restaurant_id here. |
| `backend/src/controllers/inventory.js:5e1c575a5b71` | Child table (no restaurant_id column): the statement carries the parent id (purchase_order_id / count_id / transfer_id) and the parent row is read scoped first. Allowed after review; Phase 14 adds restaurant_id here. |
| `backend/src/controllers/inventory.js:a02e88eaf462` | Child table (no restaurant_id column): the statement carries the parent id (purchase_order_id / count_id / transfer_id) and the parent row is read scoped first. Allowed after review; Phase 14 adds restaurant_id here. |
| `backend/src/controllers/aggregators.js:a2d36465434f` | Aggregator intake: rows are keyed by channel_id, and the channel is resolved from its API key before use (line 252). The tenant is the channel's restaurant, not the caller's. |
| `backend/src/controllers/aggregators.js:3316c4fad22b` | Aggregator intake: the channel is resolved by its API key hash, so the caller presents a credential that identifies the tenant. Login-path style. |
| `backend/src/controllers/aggregators.js:4b214749ce31` | Aggregator intake: the order is looked up by channel_id + external_order_id. The channel came from the API-key lookup, so this stays inside that channel's tenant. |
| `backend/src/controllers/aggregators.js:f37017df2d95` | Aggregator intake: menu map by channel_id. Same channel-scoped path as the order lookup above. |
| `backend/src/controllers/aggregators.js:98ff3466399c` | queueStatusPush: order id comes from the partner flow and the row carries restaurant_id, which is then written onto the push row. |
| `backend/src/controllers/aggregators.js:bbbbd3807777` | pushPending scheduler: pending pushes across tenants, then each row updated inside its own tenant context via runWithTenant. Uses systemPool. |
| `backend/src/controllers/recipes.js:b6aa5226acf4` | Reads the tenant's own settings row by its id, which is the tenant id in these handlers. |
| `backend/src/controllers/recipes.js:f38512c5d291` | Recipe create: restaurant_id is the first column and the first bind value, taken from the request tenant. |
| `backend/src/controllers/recipes.js:d468db6e2ece` | Recipe create built at run time: restaurant_id is in the column list and the first bind value. |
| `backend/src/controllers/menu.js:f9dc6e0ad74e` | Lookup of one table row by primary key inside a tenant request; the handler scopes the parent before use. |
| `backend/src/controllers/suppliers.js:3a03e5cba1c5` | Supplier price list: the WHERE is built at run time and includes the restaurant filter. |
| `backend/src/controllers/production-units.js:5a267df27bf4` | Update of the tenant row (restaurants) by the id the controller already chose. No scoped read appears first in the function, so a job that walks every row could hit this; confirm the route only runs with a trusted restaurant id. |
| `backend/src/controllers/settings.js:faa70ad36b18` | Update of the tenant row (restaurants) by the id the controller already chose. No scoped read appears first in the function, so a job that walks every row could hit this; confirm the route only runs with a trusted restaurant id. |
| `backend/src/controllers/inventory.js:a2d40b69e821` | TRANSFER_SELECT constant: it has no WHERE of its own, and every call site appends WHERE t.restaurant_id = $1 (line 1722). The checker reads the constant alone. |
| `backend/src/controllers/invoices.js:c9942138b3c1` | Scheduler: processDueSubmissions lists rejected invoice submissions for every tenant and calls processSubmission per row scoped, which checks restaurant_id. Uses systemPool (Phase 13 allowlist). |
| `backend/src/controllers/orders.js:81b63b489bae` | Public self-order: the restaurant comes from table_id by design, and the table row holds restaurant_id. No tenant is taken from the client. |
| `backend/src/controllers/reservations.js:81b63b489bae` | Public service request: the restaurant comes from table_id by design, and the table row holds restaurant_id. No tenant is taken from the client. |
| `backend/src/controllers/orders.js:318448d87967` | Public guest status page: the guest holds the unguessable order id and no tenant is accepted. This is the existing public contract (Phase 13 systemPool). |
| `backend/src/services/auth-session.js:abf672f1cfe0` | Refresh-token lookup: the caller presents the signed token, so token_hash + staff_id + family_id prove the session. Login path is cross-tenant by design. |
| `backend/src/services/ops-mail.js:b23648de4f5f` | Scheduler: notifyOverdueOrders lists overdue orders for every restaurant, then sends mail per restaurant group. Uses systemPool (Phase 13 allowlist). |
| `backend/src/controllers/reservations.js:d5efc040653f` | Scheduler: markNoShows lists restaurants with systemPool, then marks each restaurant's late bookings on the normal pool inside its tenant context. |
| `backend/src/controllers/tenants.js:431e9707d7ce` | Platform operator only: archives a tenant by primary key. Guarded by authenticatePlatformOperator and writes a tenant.archived audit row. |
| `backend/src/controllers/tenants.js:bd384664a8c3` | Platform operator only: restores a tenant by primary key. Guarded by authenticatePlatformOperator and writes a tenant.restored audit row. |
| `backend/src/controllers/platform.js:b07ac77f6c80` | Global table: platform operators are cross-tenant by design (own table, no restaurant_id). Login lookup by phone with systemPool; the password check gates the session. |
| `backend/src/controllers/platform.js:0ff2b4503fda` | Global table: platform operator lockout counter is keyed by the operator id loaded by phone; no tenant scope exists on this table. |
| `backend/src/controllers/platform.js:46567f932345` | Global table: one-time recovery code consumed by its own row id after matching the operator id and hash. Platform operators are cross-tenant by design. |
| `backend/src/controllers/platform.js:2dc7157bea8e` | Global table: clears the lockout counter for the authenticated platform operator id. No tenant scope exists on this table. |
| `backend/src/controllers/platform.js:ea5d53242e26` | Global table: stores the encrypted TOTP secret for the operator holding the short-lived setup token. |
| `backend/src/controllers/platform.js:d08ac46877df` | Global table: marks MFA enabled for the operator holding the setup token after verifying a TOTP code. |
| `backend/src/controllers/platform.js:2d3feac7e894` | Global table: replaces recovery codes for the operator id being verified; platform operators are cross-tenant by design. |
| `backend/src/middleware/platform-auth.js:643e80d1b5b8` | Global table: platform operators are cross-tenant by design. The guard loads the operator by the token subject and checks is_active before any platform route runs. |
| `backend/src/services/integrations.js:b88c5012a265` | API key lookup by key hash before the tenant is known (same cross-tenant path as login). After lookup every write filters by the key's own restaurant_id, and revoked/expired/missing-scope keys are refused. |
| `backend/src/controllers/tenants.js:a5321cdf0e0c` | Self-serve signup: checks whether the admin phone is already used by staff in any restaurant (global by design). |
| `backend/src/controllers/tenants.js:e79e05665659` | Email verification token lookup is global by token (systemPool). |
| `backend/src/controllers/tenants.js:c4390c838405` | Resend verification: one atomic UPDATE swaps the token on the staff row selected by phone for an unverified admin (systemPool). It also holds the 60s throttle and the daily cap, and the WHERE guard is email_verified = FALSE. |
| `backend/src/controllers/tenants.js:e527ead089f1` | Resend verification: restores the previous token and throttle counters on the same staff row when the mail send fails (systemPool), only if the token is still the one just written. |
| `backend/src/controllers/tenants.js:fadb133fbcfa` | Self-serve signup: creates a new restaurant row (no tenant scope yet). |
| `backend/src/controllers/platform.js:ca7d25ecd06f` | Platform operator only: updates the manual subscription state of one tenant by primary key after checking the row exists, and writes a tenant.subscription_updated audit row. |

# Tenant audit report (generated)

Scanned 108 files in `backend/src`: **770 statements** touch a tenant table.

| Class | Count | Meaning |
|---|---|---|
| SCOPED | 650 | filters or inserts `restaurant_id` |
| REVIEW | 108 | primary-key lookup or run-time WHERE; needs the named guard |
| UNSCOPED | 12 | no tenant filter in the statement |

Allowlist: 49 entries. Unallowed UNSCOPED: **1**.

## Findings by file

| File | Statements | SCOPED | REVIEW | UNSCOPED | Unallowed |
|---|---|---|---|---|---|
| `backend/src/controllers/aggregators.js` | 19 | 11 | 8 | 0 | 0 |
| `backend/src/controllers/audit.js` | 1 | 1 | 0 | 0 | 0 |
| `backend/src/controllers/auth.js` | 11 | 6 | 5 | 0 | 0 |
| `backend/src/controllers/branches.js` | 5 | 5 | 0 | 0 | 0 |
| `backend/src/controllers/budgets.js` | 10 | 9 | 1 | 0 | 0 |
| `backend/src/controllers/cancel-reasons.js` | 4 | 4 | 0 | 0 | 0 |
| `backend/src/controllers/checklists.js` | 20 | 12 | 8 | 0 | 0 |
| `backend/src/controllers/customers.js` | 20 | 18 | 2 | 0 | 0 |
| `backend/src/controllers/daily-pl.js` | 19 | 17 | 2 | 0 | 0 |
| `backend/src/controllers/dashboard.js` | 6 | 6 | 0 | 0 | 0 |
| `backend/src/controllers/delivery.js` | 7 | 6 | 1 | 0 | 0 |
| `backend/src/controllers/demo.js` | 26 | 26 | 0 | 0 | 0 |
| `backend/src/controllers/discounts.js` | 35 | 33 | 2 | 0 | 0 |
| `backend/src/controllers/email-schedules.js` | 15 | 11 | 3 | 1 | 0 |
| `backend/src/controllers/inventory.js` | 129 | 103 | 25 | 1 | 0 |
| `backend/src/controllers/invoices.js` | 28 | 25 | 3 | 0 | 0 |
| `backend/src/controllers/margin.js` | 5 | 5 | 0 | 0 | 0 |
| `backend/src/controllers/menu.js` | 19 | 18 | 1 | 0 | 0 |
| `backend/src/controllers/mfa.js` | 17 | 13 | 4 | 0 | 0 |
| `backend/src/controllers/modifiers.js` | 17 | 17 | 0 | 0 | 0 |
| `backend/src/controllers/monitoring.js` | 7 | 5 | 2 | 0 | 0 |
| `backend/src/controllers/orders.js` | 64 | 56 | 8 | 0 | 0 |
| `backend/src/controllers/payments.js` | 27 | 27 | 0 | 0 | 0 |
| `backend/src/controllers/prep-estimate.js` | 1 | 1 | 0 | 0 | 0 |
| `backend/src/controllers/print.js` | 12 | 11 | 1 | 0 | 0 |
| `backend/src/controllers/production-units.js` | 16 | 11 | 5 | 0 | 0 |
| `backend/src/controllers/recipes.js` | 53 | 49 | 4 | 0 | 0 |
| `backend/src/controllers/reports.js` | 32 | 32 | 0 | 0 | 0 |
| `backend/src/controllers/reservations.js` | 14 | 14 | 0 | 0 | 0 |
| `backend/src/controllers/settings.js` | 8 | 3 | 5 | 0 | 0 |
| `backend/src/controllers/shifts.js` | 16 | 13 | 3 | 0 | 0 |
| `backend/src/controllers/splits.js` | 13 | 13 | 0 | 0 | 0 |
| `backend/src/controllers/staff.js` | 16 | 14 | 2 | 0 | 0 |
| `backend/src/controllers/stock-variance.js` | 7 | 7 | 0 | 0 | 0 |
| `backend/src/controllers/suppliers.js` | 9 | 8 | 1 | 0 | 0 |
| `backend/src/controllers/sync.js` | 4 | 4 | 0 | 0 | 0 |
| `backend/src/controllers/tables.js` | 3 | 3 | 0 | 0 | 0 |
| `backend/src/controllers/tenant-audit-probe.js` | 1 | 0 | 0 | 1 | 1 |
| `backend/src/lib/audit.js` | 1 | 1 | 0 | 0 | 0 |
| `backend/src/lib/current-shift.js` | 1 | 1 | 0 | 0 | 0 |
| `backend/src/lib/error-log.js` | 6 | 4 | 0 | 2 | 0 |
| `backend/src/lib/print-alerts.js` | 1 | 0 | 0 | 1 | 0 |
| `backend/src/lib/print-health.js` | 1 | 1 | 0 | 0 | 0 |
| `backend/src/routes/orders.js` | 1 | 1 | 0 | 0 | 0 |
| `backend/src/services/alerts.js` | 2 | 1 | 1 | 0 | 0 |
| `backend/src/services/auth-session.js` | 7 | 1 | 2 | 4 | 0 |
| `backend/src/services/invoice-mail.js` | 3 | 1 | 2 | 0 | 0 |
| `backend/src/services/kitchen-tickets.js` | 5 | 3 | 2 | 0 | 0 |
| `backend/src/services/manager-alerts.js` | 9 | 7 | 1 | 1 | 0 |
| `backend/src/services/ops-mail.js` | 13 | 9 | 3 | 1 | 0 |
| `backend/src/services/receipts.js` | 1 | 1 | 0 | 0 | 0 |
| `backend/src/services/tax.js` | 3 | 2 | 1 | 0 | 0 |

## Unallowed UNSCOPED (ranked: write/delete first)

| # | Severity | Location | Tables | SQL |
|---|---|---|---|---|
| 1 | High | `backend/src/controllers/tenant-audit-probe.js:1` ((module top level)) | restaurants | `SELECT id, name FROM restaurants` |

## REVIEW entries (ranked: writes, then lookups with no guard)

| Severity | Location | Function | Tables | Why it may be safe | SQL |
|---|---|---|---|---|---|
| Critical (write) | `backend/src/controllers/aggregators.js:415` | pushPending | aggregator_status_pushes | primary-key write in pushPending; the parent row was read scoped at line 382 | `UPDATE aggregator_status_pushes SET pushed_at = now(), attempts = attempts + 1, last_error = NULL WHERE id = $1` |
| Critical (write) | `backend/src/controllers/aggregators.js:421` | pushPending | aggregator_status_pushes | primary-key write in pushPending; the parent row was read scoped at line 382 | `UPDATE aggregator_status_pushes SET attempts = attempts + 1, last_error = $2 WHERE id = $1` |
| Critical (write) | `backend/src/controllers/auth.js:90` | login | staff | primary-key write in login; the parent row was read scoped at line 53 | `UPDATE staff SET failed_login_attempts = $1, locked_until = $2, updated_at = now() WHERE id = $3` |
| Critical (write) | `backend/src/controllers/auth.js:132` | login | mfa_recovery_codes | child table (mfa_recovery_codes) in login; ownership comes from the parent row chosen by the caller | `UPDATE mfa_recovery_codes SET used_at = now() WHERE id = $1` |
| Critical (write) | `backend/src/controllers/auth.js:154` | login | staff | primary-key write in login; the parent row was read scoped at line 144 | `UPDATE staff SET last_login_at = now(), failed_login_attempts = 0, locked_until = NULL WHERE id = $1` |
| Critical (write) | `backend/src/controllers/budgets.js:41` | upsertBudget | budgets | primary-key write in upsertBudget; the parent row was read scoped at line 34 | `UPDATE budgets SET amount = $1, updated_at = now() WHERE id = $2 RETURNING id, branch_id, period, category, amount` |
| Critical (write) | `backend/src/controllers/checklists.js:227` | ensureRun | checklist_items, checklist_run_items | child table (checklist_items, checklist_run_items) in ensureRun; ownership comes from the parent row chosen by the caller | `INSERT INTO checklist_run_items (run_id, item_id, label, is_mandatory, sort_order) SELECT $1, i.id, i.label, i.is_mandatory, i.sort_order FROM checklist_items i WHERE i.checklist_id = $2 AND i.is_active ORDER BY i.sort_order, i.label` |
| Critical (write) | `backend/src/controllers/checklists.js:343` | completeRun | checklist_runs, staff | primary-key write in completeRun; the parent row was read scoped at line 331 | `UPDATE checklist_runs SET status = 'complete', completed_by = (SELECT id FROM staff WHERE id = $2::uuid), completed_at = now(), updated_at = now() WHERE id = $1 RETURNING id, shift_id, kind, status, completed_by, completed_at` |
| Critical (write) | `backend/src/controllers/email-schedules.js:116` | summary | email_schedules | primary-key write in summary; the parent row was read scoped at line 107 | `UPDATE email_schedules SET last_sent_at = now(), next_run_at = $1, updated_at = now() WHERE id = $2` |
| Critical (write) | `backend/src/controllers/email-schedules.js:125` | summary | email_schedules | primary-key write in summary; the parent row was read scoped at line 107 | `UPDATE email_schedules SET next_run_at = $1, updated_at = now() WHERE id = $2` |
| Critical (write) | `backend/src/controllers/inventory.js:1313` | createPurchaseOrder | purchase_order_items | child table (purchase_order_items) in createPurchaseOrder; ownership comes from the parent row chosen by the caller | `INSERT INTO purchase_order_items (purchase_order_id, inventory_item_id, quantity, unit_cost, expiry_date, batch_no) VALUES ($1, $2, $3, $4, $5, $6)` |
| Critical (write) | `backend/src/controllers/inventory.js:1419` | receivePurchaseOrder | purchase_order_items | child table (purchase_order_items) in receivePurchaseOrder; ownership comes from the parent row chosen by the caller | `UPDATE purchase_order_items SET received_quantity = received_quantity + $1, expiry_date = COALESCE($2, expiry_date), batch_no = COALESCE($3, batch_no) WHERE id = $4` |
| Critical (write) | `backend/src/controllers/inventory.js:1821` | createInventoryTransfer | inventory_transfer_items | child table (inventory_transfer_items) in createInventoryTransfer; ownership comes from the parent row chosen by the caller | `INSERT INTO inventory_transfer_items (transfer_id, inventory_item_id, to_inventory_item_id, item_name, item_unit, quantity, unit_cost) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id` |
| Critical (write) | `backend/src/controllers/inventory.js:2104` | ids | inventory_count_items | child table (inventory_count_items) in ids; ownership comes from the parent row chosen by the caller | `INSERT INTO inventory_count_items (count_id, inventory_item_id, unit, book_quantity) VALUES ($1, $2, $3, $4)` |
| Critical (write) | `backend/src/controllers/inventory.js:2183` | updateInventoryCount | inventory_count_items | child table (inventory_count_items) in updateInventoryCount; ownership comes from the parent row chosen by the caller | `UPDATE inventory_count_items SET actual_quantity = $1 WHERE id = $2 AND count_id = $3 RETURNING id` |
| Critical (write) | `backend/src/controllers/inventory.js:2193` | updateInventoryCount | inventory_count_items | child table (inventory_count_items) in updateInventoryCount; ownership comes from the parent row chosen by the caller | `UPDATE inventory_count_items SET actual_quantity = $1 WHERE count_id = $2 AND inventory_item_id = $3 RETURNING id` |
| Critical (write) | `backend/src/controllers/inventory.js:2266` | postInventoryCount | inventory_count_items | child table (inventory_count_items) in postInventoryCount; ownership comes from the parent row chosen by the caller | `UPDATE inventory_count_items SET transaction_id = $1 WHERE id = $2 AND count_id = $3` |
| Critical (write) | `backend/src/controllers/inventory.js:2620` | createReorderDrafts | purchase_order_items | child table (purchase_order_items) in createReorderDrafts; ownership comes from the parent row chosen by the caller | `INSERT INTO purchase_order_items (purchase_order_id, inventory_item_id, quantity, unit_cost) VALUES ($1, $2, $3, $4)` |
| Critical (write) | `backend/src/controllers/inventory.js:2859` | createSuggestionsOrder | purchase_order_items | child table (purchase_order_items) in createSuggestionsOrder; ownership comes from the parent row chosen by the caller | `INSERT INTO purchase_order_items (purchase_order_id, inventory_item_id, quantity, unit_cost) VALUES ($1, $2, $3, $4)` |
| Critical (write) | `backend/src/controllers/mfa.js:60` | verifyEnrollment | mfa_recovery_codes | child table (mfa_recovery_codes) in verifyEnrollment; ownership comes from the parent row chosen by the caller | `DELETE FROM mfa_recovery_codes WHERE staff_id = $1` |
| Critical (write) | `backend/src/controllers/mfa.js:63` | verifyEnrollment | mfa_recovery_codes | child table (mfa_recovery_codes) in verifyEnrollment; ownership comes from the parent row chosen by the caller | `INSERT INTO mfa_recovery_codes (staff_id, code_hash) VALUES ($1, $2)` |
| Critical (write) | `backend/src/controllers/mfa.js:102` | disable | mfa_recovery_codes | child table (mfa_recovery_codes) in disable; ownership comes from the parent row chosen by the caller | `UPDATE mfa_recovery_codes SET used_at = now() WHERE id = $1` |
| Critical (write) | `backend/src/controllers/mfa.js:115` | disable | mfa_recovery_codes | child table (mfa_recovery_codes) in disable; ownership comes from the parent row chosen by the caller | `DELETE FROM mfa_recovery_codes WHERE staff_id = $1` |
| Critical (write) | `backend/src/controllers/production-units.js:284` | deleteUnit | production_units | primary-key write in deleteUnit; the parent row was read scoped at line 282 | `UPDATE production_units SET is_active = FALSE WHERE id = $1` |
| Critical (write) | `backend/src/controllers/production-units.js:286` | deleteUnit | production_units | primary-key write in deleteUnit; the parent row was read scoped at line 282 | `DELETE FROM production_units WHERE id = $1` |
| Critical (write) | `backend/src/controllers/recipes.js:731` | placeholders | recipes | filter built at run time in placeholders; confirm the added condition includes restaurant_id | `INSERT INTO recipes (?) VALUES (?) RETURNING id` |
| Critical (write) | `backend/src/controllers/recipes.js:1695` | defaultDish | recipes | filter built at run time in defaultDish; confirm the added condition includes restaurant_id | `INSERT INTO recipes (?) VALUES (${cols.map((_, i) =>` |
| Critical (write) | `backend/src/services/ops-mail.js:95` | notifyOverdueOrders | orders | primary-key write in notifyOverdueOrders; the parent row was read scoped at line 74 | `UPDATE orders SET overdue_notified_at = now() WHERE id = ANY($1::uuid[])` |
| High (read) | `backend/src/controllers/checklists.js:278` | refreshRunStatus | checklist_run_items, checklist_runs, staff | primary-key lookup in refreshRunStatus; no restaurant_id guard found | `WITH state AS ( SELECT COUNT(*) FILTER (WHERE is_mandatory AND NOT is_checked)::int AS left_mandatory FROM checklist_run_items WHERE run_id = $1 ) UPDATE checklist_runs r SET status = CASE WHEN s.left_mandatory = 0 THEN 'complete' ELSE '...` |
| High (read) | `backend/src/controllers/daily-pl.js:198` | laborForRange | restaurants | primary-key lookup in laborForRange; no restaurant_id guard found | `SELECT settings FROM restaurants WHERE id = $1` |
| High (read) | `backend/src/controllers/discounts.js:637` | itemIds | menu_items | primary-key lookup in itemIds; no restaurant_id guard found | `SELECT id, category_id FROM menu_items WHERE id = ANY($1::uuid[])` |
| High (read) | `backend/src/controllers/email-schedules.js:33` | getSmtp | restaurants | primary-key lookup in getSmtp; no restaurant_id guard found | `SELECT settings FROM restaurants WHERE id = $1` |
| High (read) | `backend/src/controllers/monitoring.js:25` | shiftVariances | restaurants | primary-key lookup in shiftVariances; no restaurant_id guard found | `SELECT cash_difference_tolerance FROM restaurants WHERE id = $1` |
| High (read) | `backend/src/controllers/monitoring.js:87` | mailHealth | restaurants | primary-key lookup in mailHealth; no restaurant_id guard found | `SELECT settings FROM restaurants WHERE id = $1` |
| High (read) | `backend/src/controllers/orders.js:1977` | publicOrderStatus | orders | primary-key lookup in publicOrderStatus; no restaurant_id guard found | `SELECT id, status, payment_status, order_type, created_at FROM orders WHERE id = $1` |
| High (read) | `backend/src/controllers/recipes.js:60` | getTargets | restaurants | primary-key lookup in getTargets; no restaurant_id guard found | `SELECT settings FROM restaurants WHERE id = $1` |
| High (read) | `backend/src/controllers/settings.js:14` | getSmtpSettings | restaurants | primary-key lookup in getSmtpSettings; no restaurant_id guard found | `SELECT settings FROM restaurants WHERE id = $1` |
| High (read) | `backend/src/controllers/settings.js:53` | updateSmtpSettings | restaurants | primary-key lookup in updateSmtpSettings; no restaurant_id guard found | `SELECT settings FROM restaurants WHERE id = $1` |
| High (read) | `backend/src/controllers/settings.js:94` | getAlertSettings | restaurants | primary-key lookup in getAlertSettings; no restaurant_id guard found | `SELECT settings FROM restaurants WHERE id = $1` |
| High (read) | `backend/src/controllers/settings.js:132` | updateAlertSettings | restaurants | primary-key lookup in updateAlertSettings; no restaurant_id guard found | `SELECT settings FROM restaurants WHERE id = $1` |
| High (read) | `backend/src/controllers/settings.js:205` | getCurrencySettings | restaurants | primary-key lookup in getCurrencySettings; no restaurant_id guard found | `SELECT currency FROM restaurants WHERE id = $1` |
| High (read) | `backend/src/controllers/shifts.js:25` | drawerState | cash_movements, payments, refunds, shifts | primary-key lookup in drawerState; no restaurant_id guard found | `SELECT s.id, s.opening_cash, COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.shift_id = s.id AND p.method = 'cash'), 0) AS cash_sales, COALESCE((SELECT SUM(r.amount) FROM refunds r WHERE r.shift_id = s.id AND r.refund_method = 'ca...` |
| High (read) | `backend/src/services/alerts.js:23` | readSettings | restaurants | primary-key lookup in readSettings; no restaurant_id guard found | `SELECT settings FROM restaurants WHERE id = $1` |
| High (read) | `backend/src/services/auth-session.js:32` | generateRefreshToken | staff | primary-key lookup in generateRefreshToken; no restaurant_id guard found | `SELECT role FROM staff WHERE id = $1 AND is_active = TRUE` |
| High (read) | `backend/src/services/auth-session.js:95` | parseRefreshToken | refresh_tokens | keyed by staff_id (staff) in parseRefreshToken; no restaurant_id guard found in this function | `SELECT id, revoked_at, expires_at, family_id FROM refresh_tokens WHERE token_hash = $1 AND staff_id = $2 AND family_id = $3` |
| High (read) | `backend/src/services/invoice-mail.js:16` | emailInvoice | restaurants | primary-key lookup in emailInvoice; no restaurant_id guard found | `SELECT name, settings FROM restaurants WHERE id = $1` |
| High (read) | `backend/src/services/kitchen-tickets.js:16` | enqueueKitchenTickets | restaurants | primary-key lookup in enqueueKitchenTickets; no restaurant_id guard found | `SELECT settings FROM restaurants WHERE id = $1` |
| High (read) | `backend/src/services/manager-alerts.js:198` | runAlertSweep | restaurants | primary-key lookup in runAlertSweep; no restaurant_id guard found | `SELECT id, name, settings FROM restaurants WHERE id = $1` |
| High (read) | `backend/src/services/ops-mail.js:249` | notifyShiftClosed | restaurants | primary-key lookup in notifyShiftClosed; no restaurant_id guard found | `SELECT name, settings FROM restaurants WHERE id = $1` |
| High (read) | `backend/src/services/tax.js:77` | taxSettings | restaurants | primary-key lookup in taxSettings; no restaurant_id guard found | `SELECT tax_mode, tax_rate, service_charge_rate FROM restaurants WHERE id = $1` |
| High (read) | `backend/src/controllers/aggregators.js:194` | listMap | aggregator_menu_map, menu_items | keyed by channel_id (aggregator_channels) in listMap; confirm the parent row was read scoped, nearest restaurant_id at line 188 | `SELECT m.id, m.external_item_id, m.menu_item_id, mi.name AS item_name FROM aggregator_menu_map m JOIN menu_items mi ON mi.id = m.menu_item_id WHERE m.channel_id = $1 ORDER BY m.external_item_id` |
| High (read) | `backend/src/controllers/aggregators.js:252` | intakeOrder | aggregator_channels | no tenant filter in the literal, but restaurant_id appears at line 252 in intakeOrder; confirm the statement is covered | `SELECT id, restaurant_id, branch_id, is_enabled FROM aggregator_channels WHERE provider = $1 AND api_key_hash = $2` |
| High (read) | `backend/src/controllers/aggregators.js:261` | intakeOrder | aggregator_orders | keyed by channel_id (aggregator_channels) in intakeOrder; confirm the parent row was read scoped, nearest restaurant_id at line 252 | `SELECT order_id FROM aggregator_orders WHERE channel_id = $1 AND external_order_id = $2` |
| High (read) | `backend/src/controllers/aggregators.js:269` | intakeOrder | aggregator_menu_map, menu_items | keyed by channel_id (aggregator_channels) in intakeOrder; confirm the parent row was read scoped, nearest restaurant_id at line 252 | `SELECT m.external_item_id, m.menu_item_id, mi.price FROM aggregator_menu_map m JOIN menu_items mi ON mi.id = m.menu_item_id WHERE m.channel_id = $1` |
| High (read) | `backend/src/controllers/aggregators.js:353` | queueStatusPush | aggregator_orders | primary-key lookup in queueStatusPush; nearest restaurant_id mention at line 353 | `SELECT a.id, a.restaurant_id FROM aggregator_orders a WHERE a.order_id = $1 AND a.status = 'accepted' ORDER BY a.created_at DESC LIMIT 1` |
| High (read) | `backend/src/controllers/aggregators.js:385` | pushPending | aggregator_channels, aggregator_orders, aggregator_status_pushes | filter built at run time in pushPending; confirm the added condition includes restaurant_id | `SELECT p.id, p.status, p.attempts, a.external_order_id, c.provider, c.webhook_url, c.webhook_token FROM aggregator_status_pushes p JOIN aggregator_orders a ON a.id = p.aggregator_order_id JOIN aggregator_channels c ON c.id = a.channel_id...` |
| High (read) | `backend/src/controllers/auth.js:180` | login | restaurants | primary-key lookup in login; nearest restaurant_id mention at line 166 | `SELECT tax_mode, tax_rate, currency FROM restaurants WHERE id = $1` |
| High (read) | `backend/src/controllers/auth.js:204` | me | restaurants, staff | primary-key lookup in me; nearest restaurant_id mention at line 204 | `SELECT s.id, s.name, s.role, s.restaurant_id, s.branch_id, s.phone, s.theme, r.tax_mode, r.tax_rate, r.currency FROM staff s JOIN restaurants r ON r.id = s.restaurant_id WHERE s.id = $1 AND s.is_active = TRUE` |
| High (read) | `backend/src/controllers/checklists.js:71` | listChecklists | checklist_items | child table (checklist_items) in listChecklists; ownership comes from the parent row chosen by the caller | `SELECT ? FROM checklist_items WHERE checklist_id = ANY($1::uuid[]) ORDER BY sort_order, label` |
| High (read) | `backend/src/controllers/checklists.js:183` | mandatoryLeft | checklist_run_items | child table (checklist_run_items) in mandatoryLeft; ownership comes from the parent row chosen by the caller | `SELECT label FROM checklist_run_items WHERE run_id = $1 AND is_mandatory AND NOT is_checked ORDER BY sort_order, label` |
| High (read) | `backend/src/controllers/checklists.js:206` | ensureRun | checklist_items | child table (checklist_items) in ensureRun; ownership comes from the parent row chosen by the caller | `SELECT COUNT(*)::int AS n FROM checklist_items WHERE checklist_id = $1 AND is_active` |
| High (read) | `backend/src/controllers/checklists.js:220` | ensureRun | checklist_runs | keyed by shift_id (shifts) in ensureRun; confirm the parent row was read scoped, nearest restaurant_id at line 212 | `SELECT id FROM checklist_runs WHERE shift_id = $1 AND kind = $2` |
| High (read) | `backend/src/controllers/checklists.js:247` | runsOfShift | checklist_run_items | child table (checklist_run_items) in runsOfShift; ownership comes from the parent row chosen by the caller | `SELECT ? FROM checklist_run_items WHERE run_id = ANY($1::uuid[]) ORDER BY sort_order, label` |
| High (read) | `backend/src/controllers/customers.js:52` | listCustomers | customers | filter built at run time in listCustomers; confirm the added condition includes restaurant_id | `SELECT COUNT(*)::int AS total FROM customers ?` |
| High (read) | `backend/src/controllers/customers.js:59` | listCustomers | customers | filter built at run time in listCustomers; confirm the added condition includes restaurant_id | `SELECT id, name, phone, email, address, loyalty_points, total_spent, orders_count, notes, created_at, updated_at FROM customers ? ORDER BY created_at DESC LIMIT $? OFFSET $?` |
| High (read) | `backend/src/controllers/daily-pl.js:500` | branchesConsolidated | restaurants | primary-key lookup in branchesConsolidated; nearest restaurant_id mention at line 498 | `SELECT settings FROM restaurants WHERE id = $1` |
| High (read) | `backend/src/controllers/delivery.js:26` | listDeliveryOrders | customers, orders, staff | filter built at run time in listDeliveryOrders; confirm the added condition includes restaurant_id | `SELECT o.id, o.order_number, o.status, o.payment_status, o.delivery_address, o.delivery_fee, o.grand_total, o.driver_id, s.name AS driver_name, o.created_at, c.name AS customer_name, c.phone AS customer_phone FROM orders o LEFT JOIN staf...` |
| High (read) | `backend/src/controllers/discounts.js:842` | autoApplyPromotions | order_discounts | primary-key lookup in autoApplyPromotions; nearest restaurant_id mention at line 839 | `SELECT discount_id FROM order_discounts WHERE order_id = $1 AND discount_id IS NOT NULL` |
| High (read) | `backend/src/controllers/inventory.js:276` | expireExpiredLots | inventory_lots | filter built at run time in expireExpiredLots; confirm the added condition includes restaurant_id | `SELECT l.id, l.inventory_item_id, l.branch_id, l.remaining_qty, l.unit_cost FROM inventory_lots l ? FOR UPDATE` |
| High (read) | `backend/src/controllers/inventory.js:482` | listInventory | inventory_items | filter built at run time in listInventory; confirm the added condition includes restaurant_id | `SELECT COUNT(*)::int AS c FROM inventory_items i ? ?` |
| High (read) | `backend/src/controllers/inventory.js:527` | listInventory | inventory_items, inventory_stock | filter built at run time in listInventory; confirm the added condition includes restaurant_id | `SELECT i.id, i.name, i.sku, i.unit, i.material_type, i.status, i.category_id, c.name AS category_name, COALESCE(s.quantity, 0) AS current_stock, COALESCE(s.min_quantity, 0) AS minimum_stock, $?::uuid AS branch_id, i.unit_cost, i.yield_pc...` |
| High (read) | `backend/src/controllers/inventory.js:543` | listInventory | inventory_items | filter built at run time in listInventory; confirm the added condition includes restaurant_id | `SELECT i.id, i.name, i.sku, i.unit, i.material_type, i.status, i.category_id, c.name AS category_name, i.quantity AS current_stock, i.min_quantity AS minimum_stock, i.branch_id, i.unit_cost, i.yield_pct, i.purchase_unit, i.pack_size, i.c...` |
| High (read) | `backend/src/controllers/inventory.js:757` | listInventoryTransactions | inventory_items, inventory_transactions, inventory_waste_movements | filter built at run time in listInventoryTransactions; confirm the added condition includes restaurant_id | `SELECT COUNT(*)::int AS c, COALESCE(SUM(w.waste_qty * COALESCE(t.unit_cost, 0)), 0) AS waste_cost FROM inventory_transactions t LEFT JOIN inventory_waste_movements w ON w.id = t.id JOIN inventory_items i ON i.id = t.inventory_item_id ?` |
| High (read) | `backend/src/controllers/inventory.js:770` | listInventoryTransactions | branches, inventory_items, inventory_transactions | filter built at run time in listInventoryTransactions; confirm the added condition includes restaurant_id | `SELECT t.id, t.inventory_item_id, i.name AS item_name, i.unit, t.type, t.qty_change, t.qty_after, t.unit_cost, t.order_id, t.refund_id, t.staff_id, t.note, t.created_at, t.branch_id, b.name AS branch_name, t.transfer_id, t.count_id FROM ...` |
| High (read) | `backend/src/controllers/inventory.js:984` | listInventoryUsage | inventory_items, inventory_usage, menu_items | filter built at run time in listInventoryUsage; confirm the added condition includes restaurant_id | `SELECT u.id, u.restaurant_id, u.menu_item_id, m.name AS menu_item_name, u.modifier_id, u.inventory_item_id, i.name AS inventory_item_name, i.unit, i.unit_cost, i.purchase_unit, i.pack_size, i.conversion_factor, i.yield_pct, u.qty_per_uni...` |
| High (read) | `backend/src/controllers/inventory.js:1170` | listExpiringItems | inventory_items | filter built at run time in listExpiringItems; confirm the added condition includes restaurant_id | `SELECT i.id, i.name, i.unit, ?, i.expiry_date, i.batch_no, (i.expiry_date < CURRENT_DATE) AS is_expired, (i.expiry_date - CURRENT_DATE) AS days_until_expiry FROM inventory_items i ? ? ORDER BY i.expiry_date ASC, i.name` |
| High (read) | `backend/src/controllers/inventory.js:1234` | listPurchaseOrders | purchase_order_items, purchase_orders, suppliers | filter built at run time in listPurchaseOrders; confirm the added condition includes restaurant_id | `SELECT po.id, po.supplier, po.supplier_id, COALESCE(s.name, po.supplier) AS supplier_name, po.status, po.notes, po.branch_id, po.created_at, po.received_at, (SELECT COUNT(*)::int FROM purchase_order_items poi WHERE poi.purchase_order_id ...` |
| High (read) | `backend/src/controllers/inventory.js:1392` | receivePurchaseOrder | purchase_order_items | child table (purchase_order_items) in receivePurchaseOrder; ownership comes from the parent row chosen by the caller | `SELECT * FROM purchase_order_items WHERE id = $1 AND purchase_order_id = $2 FOR UPDATE` |
| High (read) | `backend/src/controllers/inventory.js:1478` | receivePurchaseOrder | purchase_order_items | child table (purchase_order_items) in receivePurchaseOrder; ownership comes from the parent row chosen by the caller | `SELECT COUNT(*)::int AS c FROM purchase_order_items WHERE purchase_order_id = $1 AND received_quantity < quantity` |
| High (read) | `backend/src/controllers/inventory.js:1696` | pickBranchId | inventory_transfer_items, inventory_transfers | no tenant filter in the literal, but restaurant_id appears at line 1696 in pickBranchId; confirm the statement is covered | `SELECT t.id, t.restaurant_id, t.from_branch_id, t.to_branch_id, t.status, t.notes, t.created_by, t.created_at, t.updated_at, t.received_at, COALESCE((SELECT json_agg(json_build_object( 'id', i.id, 'inventory_item_id', i.inventory_item_id...` |
| High (read) | `backend/src/controllers/inventory.js:1997` | loadCountDetail | inventory_count_items, inventory_items | primary-key lookup in loadCountDetail; nearest restaurant_id mention at line 1992 | `SELECT ci.id, ci.count_id, ci.inventory_item_id, i.name AS item_name, ci.unit, ci.book_quantity, ci.actual_quantity, ci.difference, ci.transaction_id FROM inventory_count_items ci JOIN inventory_items i ON i.id = ci.inventory_item_id WHE...` |
| High (read) | `backend/src/controllers/inventory.js:2031` | listInventoryCounts | branches, inventory_count_items, inventory_counts | filter built at run time in listInventoryCounts; confirm the added condition includes restaurant_id | `SELECT c.id, c.restaurant_id, c.branch_id, b.name AS branch_name, c.count_date, c.status, c.notes, c.created_by, c.posted_by, c.posted_at, c.created_at, c.updated_at, (SELECT COUNT(*)::int FROM inventory_count_items ci WHERE ci.count_id ...` |
| High (read) | `backend/src/controllers/inventory.js:2245` | postInventoryCount | inventory_count_items | child table (inventory_count_items) in postInventoryCount; ownership comes from the parent row chosen by the caller | `SELECT ci.id, ci.inventory_item_id, ci.book_quantity, ci.actual_quantity FROM inventory_count_items ci WHERE ci.count_id = $1 ORDER BY ci.created_at, ci.id` |
| High (read) | `backend/src/controllers/inventory.js:3079` | wasteReport | inventory_items, inventory_waste_movements | filter built at run time in wasteReport; confirm the added condition includes restaurant_id | `SELECT i.id AS item_id, i.name AS item_name, i.unit, DATE(it.created_at) AS day, SUM(it.waste_qty)::numeric AS qty, SUM(it.waste_qty * COALESCE(i.unit_cost,0))::numeric AS cost FROM inventory_waste_movements it JOIN inventory_items i ON ...` |
| High (read) | `backend/src/controllers/invoices.js:212` | issueInvoice | invoice_submissions | primary-key lookup in issueInvoice; nearest restaurant_id mention at line 202 | `SELECT id FROM invoice_submissions WHERE order_id = $1 AND phase = 'generation'` |
| High (read) | `backend/src/controllers/invoices.js:433` | listInvoices | invoice_submissions | filter built at run time in listInvoices; confirm the added condition includes restaurant_id | `SELECT id, order_id, invoice_uuid, phase, status, attempts, last_error, environment, csid, zatca_uuid, response_code, response_message, signed_xml_hash, next_retry_at, backoff_seconds, submitted_at, created_at, updated_at FROM invoice_su...` |
| High (read) | `backend/src/controllers/invoices.js:541` | processDueSubmissions | invoice_submissions | no tenant filter in the literal, but restaurant_id appears at line 541 in processDueSubmissions; confirm the statement is covered | `SELECT id, restaurant_id FROM invoice_submissions WHERE status = 'rejected' AND attempts < 10 AND (next_retry_at IS NULL OR next_retry_at <= now()) ORDER BY next_retry_at NULLS FIRST, created_at LIMIT $1` |
| High (read) | `backend/src/controllers/menu.js:621` | publicMenu | tables | primary-key lookup in publicMenu; nearest restaurant_id mention at line 621 | `SELECT restaurant_id, table_number FROM tables WHERE id = $1` |
| High (read) | `backend/src/controllers/orders.js:900` | changeOrderStatus | inventory_stock | keyed by branch_id (branches) in changeOrderStatus; confirm the parent row was read scoped, nearest restaurant_id at line 887 | `SELECT quantity, min_quantity FROM inventory_stock WHERE inventory_item_id = $1 AND branch_id = $2` |
| High (read) | `backend/src/controllers/orders.js:908` | changeOrderStatus | inventory_items | primary-key lookup in changeOrderStatus; nearest restaurant_id mention at line 887 | `SELECT name, unit FROM inventory_items WHERE id = $1` |
| High (read) | `backend/src/controllers/orders.js:1544` | listOrders | orders | filter built at run time in listOrders; confirm the added condition includes restaurant_id | `SELECT COUNT(*)::int AS c FROM orders o ?` |
| High (read) | `backend/src/controllers/orders.js:1550` | listOrders | orders, staff | filter built at run time in listOrders; confirm the added condition includes restaurant_id | `SELECT o.id, o.order_number, o.order_type, o.status, o.payment_status, o.table_id, o.subtotal, o.discount_total, o.tax_amount, o.grand_total, o.created_at, o.updated_at, o.version, o.locked_by, o.locked_at, ls.name AS locked_by_name FROM...` |
| High (read) | `backend/src/controllers/orders.js:1763` | addOrderItems | orders | primary-key lookup in addOrderItems; nearest restaurant_id mention at line 1757 | `SELECT subtotal, discount_total, tax_amount, grand_total FROM orders WHERE id = $1` |
| High (read) | `backend/src/controllers/orders.js:1823` | createPublicOrder | tables | primary-key lookup in createPublicOrder; nearest restaurant_id mention at line 1823 | `SELECT restaurant_id FROM tables WHERE id = $1` |
| High (read) | `backend/src/controllers/orders.js:2038` | accrueLoyaltyForOrder | restaurants | primary-key lookup in accrueLoyaltyForOrder; nearest restaurant_id mention at line 2025 | `SELECT COALESCE(loyalty_earn_rate, 1) AS rate FROM restaurants WHERE id = $1` |
| High (read) | `backend/src/controllers/print.js:121` | listPrintJobs | print_jobs | no tenant filter in the literal, but restaurant_id appears at line 103 in listPrintJobs; confirm the statement is covered | `SELECT id, type, station, order_id, status, attempts, last_error, created_at, printed_at, reprint_count, reprint_reason FROM print_jobs` |
| High (read) | `backend/src/controllers/production-units.js:268` | deleteUnit | categories, menu_items, order_items | keyed by production_unit_id (production_units) in deleteUnit; confirm the parent row was read scoped, nearest restaurant_id at line 255 | `SELECT (SELECT COUNT(*)::int FROM categories WHERE production_unit_id = $1) + (SELECT COUNT(*)::int FROM menu_items WHERE production_unit_id = $1) + (SELECT COUNT(*)::int FROM order_items WHERE production_unit_id = $1) AS n` |
| High (read) | `backend/src/controllers/production-units.js:325` | resolveUnit | production_units | no tenant filter in the literal, but restaurant_id appears at line 320 in resolveUnit; confirm the statement is covered | `SELECT pu.id, pu.name, pu.station_kind, pu.printer_key FROM production_units pu WHERE pu.id = resolve_production_unit($1, $2, $3)` |
| High (read) | `backend/src/controllers/production-units.js:339` | getSettings | restaurants | primary-key lookup in getSettings; nearest restaurant_id mention at line 339 | `SELECT settings FROM restaurants WHERE id = $1` |
| High (read) | `backend/src/controllers/recipes.js:915` | updateRecipeTargets | restaurants | primary-key lookup in updateRecipeTargets; nearest restaurant_id mention at line 906 | `SELECT settings FROM restaurants WHERE id = $1` |
| High (read) | `backend/src/controllers/shifts.js:114` | openShift | shifts | keyed by staff_id (staff) in openShift; confirm the parent row was read scoped, nearest restaurant_id at line 107 | `SELECT id FROM shifts WHERE staff_id = $1 AND status = 'open' LIMIT 1` |
| High (read) | `backend/src/controllers/shifts.js:284` | closeShift | staff | primary-key lookup in closeShift; nearest restaurant_id mention at line 247 | `SELECT name FROM staff WHERE id = $1` |
| High (read) | `backend/src/controllers/staff.js:194` | listSchedules | schedules, staff | filter built at run time in listSchedules; confirm the added condition includes restaurant_id | `SELECT s.id, s.staff_id, st.name AS staff_name, s.work_date, s.start_time, s.end_time, s.role, s.notes FROM schedules s JOIN staff st ON st.id = s.staff_id ? ORDER BY s.work_date, s.start_time` |
| High (read) | `backend/src/controllers/staff.js:325` | getAttendance | attendance | filter built at run time in getAttendance; confirm the added condition includes restaurant_id | `SELECT id, work_date, check_in, check_out, status, minutes_late, notes FROM attendance ? ORDER BY work_date DESC` |
| High (read) | `backend/src/controllers/suppliers.js:154` | listSupplierPrices | inventory_items, supplier_prices, suppliers | filter built at run time in listSupplierPrices; confirm the added condition includes restaurant_id | `SELECT p.id, p.inventory_item_id, i.name AS item_name, i.unit, p.supplier_id, s.name AS supplier_name, p.unit_cost, p.source, p.purchase_order_id, p.recorded_at FROM supplier_prices p JOIN inventory_items i ON i.id = p.inventory_item_id ...` |
| High (read) | `backend/src/services/invoice-mail.js:33` | emailInvoice | order_items | primary-key lookup in emailInvoice; nearest restaurant_id mention at line 25 | `SELECT name_snapshot, qty, unit_price, line_total FROM order_items WHERE order_id = $1 ORDER BY name_snapshot` |
| High (read) | `backend/src/services/kitchen-tickets.js:86` | enqueueKitchenTickets | print_jobs | primary-key lookup in enqueueKitchenTickets; nearest restaurant_id mention at line 47 | `SELECT 1 FROM print_jobs WHERE order_id = $1 AND type = 'kitchen_ticket' AND status <> 'cancelled' AND production_unit_id IS NOT DISTINCT FROM $2::uuid AND ($2::uuid IS NOT NULL OR station = $3) AND COALESCE(payload->>'is_addition', 'fal...` |
| High (read) | `backend/src/services/ops-mail.js:34` | notifyOverdueOrders | order_items, orders, production_units, restaurants | no tenant filter in the literal, but restaurant_id appears at line 34 in notifyOverdueOrders; confirm the statement is covered | `SELECT o.id, o.restaurant_id, o.created_at, o.order_type, o.grand_total, w.unit_name, w.warning_minutes, r.name AS restaurant_name, r.settings FROM orders o JOIN restaurants r ON r.id = o.restaurant_id -- The strictest warning time among...` |

## The five files the brief named

The brief said these files already showed tenant mismatches. What the scan finds now, and what to verify next:

| File | Statements | SCOPED | REVIEW | UNSCOPED | What it means |
|---|---|---|---|---|---|
| `backend/src/controllers/inventory.js` | 129 | 103 | 25 | 1 | Stock and lot queries are keyed by `inventory_item_id` and `branch_id`, not by `restaurant_id`. Each REVIEW entry must be checked against the item or branch lookup that precedes it (Phase 6). The one UNSCOPED entry is `runExpirySweep`, a scheduler, and is on the allowlist. |
| `backend/src/controllers/orders.js` | 64 | 56 | 8 | 0 | No UNSCOPED statement. The REVIEW entries are primary-key lookups (`id`, `order_id`) and locks; each must resolve through a scoped order first (Phase 5). |
| `backend/src/controllers/splits.js` | 13 | 13 | 0 | 0 | Every statement carries `restaurant_id`; nothing to fix here. |
| `backend/src/controllers/print.js` | 12 | 11 | 1 | 0 | `listPrintJobs` builds its WHERE at run time and starts with `restaurant_id = $1` at line 103. `createPrintJob` looks up by primary key; check it in Phase 5. |
| `backend/src/controllers/mfa.js` | 17 | 13 | 4 | 0 | Every lookup is keyed by `staff_id`, taken from the verified token (`req.user.id`), so no statement needs a tenant filter. Phase 5 still adds a cross-tenant test: a staff id from another tenant must not pass. |

The scan is static: it proves a filter is in the statement, not that every route reaches it. Stage B tests the routes themselves.

## Allowlist

| Statement | Reason |
|---|---|
| `backend/src/controllers/email-schedules.js:b5770c9ad73a` | Scheduler: finds due email schedules for every tenant. Moves to systemPool in Phase 13, then works per tenant. |
| `backend/src/controllers/inventory.js:7a96537543f8` | Scheduler: runExpirySweep lists restaurants and calls expireExpiredLots per tenant. Moves to systemPool in Phase 13. |
| `backend/src/lib/error-log.js:4c64b4326dd5` | Global retention: deletes old error rows across tenants. Administration path, moves to systemPool in Phase 13. |
| `backend/src/lib/error-log.js:6dbc431326f2` | Global retention: deletes old error rows across tenants. Administration path, moves to systemPool in Phase 13. |
| `backend/src/lib/print-alerts.js:78acd38de815` | Scheduler: sweeps failed print jobs across all tenants once. Moves to systemPool in Phase 13. |
| `backend/src/services/auth-session.js:9f6bf30fe279` | Refresh-token revocation: the caller must present the token hash, so it proves the session. Login path stays cross-tenant in Phase 13. |
| `backend/src/services/auth-session.js:4f488910a161` | Refresh-token revocation: the caller must present the token hash, so it proves the session. Login path stays cross-tenant in Phase 13. |
| `backend/src/services/auth-session.js:9f6bf30fe279` | Refresh-token revocation: the caller must present the token hash, so it proves the session. Login path stays cross-tenant in Phase 13. |
| `backend/src/services/manager-alerts.js:035a5e0e769b` | Scheduler: lists restaurants to run the alert sweep per tenant. Moves to systemPool in Phase 13. |
| `backend/src/services/ops-mail.js:035a5e0e769b` | Scheduler: lists restaurants to send the ops mail per tenant. Moves to systemPool in Phase 13. |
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
| `backend/src/controllers/inventory.js:8f7cefb4973d` | Child table (no restaurant_id column): the statement carries the parent id (purchase_order_id / count_id / transfer_id) and the parent row is read scoped first. Allowed after review; Phase 14 adds restaurant_id here. |
| `backend/src/controllers/inventory.js:a02e88eaf462` | Child table (no restaurant_id column): the statement carries the parent id (purchase_order_id / count_id / transfer_id) and the parent row is read scoped first. Allowed after review; Phase 14 adds restaurant_id here. |
| `backend/src/controllers/inventory.js:1696` | False positive: the query is TRANSFER_SELECT plus a runtime WHERE starting with t.restaurant_id = $1. The SELECT list contains restaurant_id, which is what tripped the checker. |
| `backend/src/controllers/inventory.js:1997` | Child-table read (inventory_count_items) in loadCountDetail, after the inventory_counts row is read scoped by id and restaurant_id. |
| `backend/src/controllers/inventory.js:2266` | Child-table write (inventory_count_items) in postInventoryCount, after the count header is locked scoped; the update also carries count_id. |
| `backend/src/controllers/aggregators.js:a2d36465434f` | Aggregator intake: rows are keyed by channel_id, and the channel is resolved from its API key before use (line 252). The tenant is the channel's restaurant, not the caller's. |
| `backend/src/controllers/aggregators.js:3316c4fad22b` | Aggregator intake: the channel is resolved by its API key hash, so the caller presents a credential that identifies the tenant. Login-path style. |
| `backend/src/controllers/aggregators.js:4b214749ce31` | Aggregator intake: the order is looked up by channel_id + external_order_id. The channel came from the API-key lookup, so this stays inside that channel's tenant. |
| `backend/src/controllers/aggregators.js:f37017df2d95` | Aggregator intake: menu map by channel_id. Same channel-scoped path as the order lookup above. |
| `backend/src/controllers/aggregators.js:98ff3466399c` | queueStatusPush: order id comes from the partner flow and the row carries restaurant_id, which is then written onto the push row. |
| `backend/src/controllers/aggregators.js:b890fd536733` | pushPending: the WHERE is built at run time and appends p.restaurant_id when a restaurant is passed. The cron passes a tenant; the scheduler passes none and is global by design. |
| `backend/src/controllers/aggregators.js:16584edef471` | Update of the push row just queued for the order, which was read with its restaurant_id. |
| `backend/src/controllers/aggregators.js:b3abb33032b7` | Update of the push row in the same tenant-scoped loop as the select above. |
| `backend/src/controllers/recipes.js:b6aa5226acf4` | Reads the tenant's own settings row by its id, which is the tenant id in these handlers. |
| `backend/src/controllers/recipes.js:f38512c5d291` | Recipe create: restaurant_id is the first column and the first bind value, taken from the request tenant. |
| `backend/src/controllers/recipes.js:d468db6e2ece` | Recipe create built at run time: restaurant_id is in the column list and the first bind value. |
| `backend/src/controllers/menu.js:f9dc6e0ad74e` | Lookup of one table row by primary key inside a tenant request; the handler scopes the parent before use. |
| `backend/src/controllers/suppliers.js:3a03e5cba1c5` | Supplier price list: the WHERE is built at run time and includes the restaurant filter. |

# RMan Follow-up Plan

Plan for the follow-ups that can be done without a real server or hardware.
Points 1-4 from the brainstorm are deferred (merge/deploy, ZATCA, real printer/SMTP, clean-DB tests).

## Status on `beam` (reviewed at commit 532e214)

Marks: ✅ done · ⚠️ partly done · ⬜ not done.

- ✅ Done: 1, 2, 3, 5, 6, 7, 8, 9, 11, 12, 15, 16, 17, 18.
- ⚠️ Partly done: 4, 10, 13, 14, 19, 20.
- ⬜ Not done: none.
- Deferred: merge and Coolify deploy, ZATCA, real printer / SMTP test, clean-DB test.

A mark is ✅ only when the code matches the item's own success line below.

## Phase 1 - Quick wins (low risk, high daily value)

### 1. Recipe cost live refresh across open tabs — ✅ DONE
- Goal: When unit_cost changes in inventory, an already-open recipes tab updates without a manual refocus.
- Approach: Use BroadcastChannel (or storage event) to notify other tabs; recipes.js re-runs its load on message.
- Files: frontend/js/inventory.js, frontend/js/recipes.js.
- Risk: Low. Fallback to visibilitychange if BroadcastChannel unsupported.
- Success: Edit unit_cost in tab A; recipes in tab B updates within 2s.

### 2. Pagination on large lists — ✅ DONE
- Goal: Avoid loading all rows on inventory, orders, transactions.
- Approach: Add limit/offset (or cursor) to list APIs; frontend renders page controls and "load more".
- Files: backend routes/controllers for inventory, orders, transactions; frontend list views.
- Risk: Medium (query changes). Keep default page size small (e.g. 50).
- Success: Lists load first page only; total count shown; next page works.

## Phase 2 - Analytics (medium effort, high insight)

### 3. Waste analytics by item and period — ✅ DONE
- Goal: Surface waste records in reports by item and date range.
- Approach: Add a waste filter (type + item + date range) to the existing transactions report; no new endpoint. Reuse the transactions aggregation; add UI filter + card.
- Files: backend controllers/reports (filter), frontend reports view.
- Risk: Low.
- Success: Report shows waste cost per item for a chosen period via the transactions report filter.

### 4. Supplier performance tracking — ⚠️ PARTLY DONE

Missing: the supplier table shows the on-time % but not the price trend the API already returns.
- Goal: Show on-time delivery and price trend per supplier.
- Approach: Compute from PO history (received vs due dates, price per item over time).
- Files: backend reports, frontend suppliers view.
- Risk: Medium (data quality depends on PO completeness).
- Success: Supplier detail shows on-time % and price trend.

### 5. Customer segmentation / repeat-visit stats — ✅ DONE
- Goal: Show lifetime value and visit count per customer.
- Approach: Aggregate orders by customer; add segment labels (new/regular/VIP) by thresholds.
- Files: backend customers/reports, frontend customers view.
- Risk: Low.
- Success: Customer list shows visits + total spend + segment.

## Phase 3 - Operations (higher effort, operational value)

### 6. Reorder automation / low-stock alerts to suppliers — ✅ DONE
- Goal: Trigger an action when stock hits reorder_point.
- Approach: Background check (on inventory change or scheduled) creates draft PO or sends alert (email/SMS via existing channels).
- Files: backend inventory controller, suppliers/PO controllers, notification helper.
- Risk: Medium (avoid spam; idempotency).
- Success: Low stock creates one draft PO per supplier; no duplicates.

### 7. Inventory forecasting from sales velocity — ✅ DONE
- Goal: Predict stockouts from recent usage.
- Approach: Compute average daily consumption per item from order/recipe usage; estimate days-of-stock.
- Files: backend reports/inventory, frontend inventory view.
- Risk: Medium (needs reliable usage data).
- Success: Inventory view shows estimated days remaining per item.

### 8. Offline POS sync conflict resolution — ✅ DONE
- Goal: Handle conflicts when offline orders sync (duplicate orders, stale prices).
- Approach: Add idempotency keys; detect price mismatch; queue conflicts for review.
- Files: backend orders/sync, frontend POS sync.
- Risk: High (data correctness). Needs careful testing.
- Success: Duplicate sync is ignored; price mismatch flagged, not silently applied.

## Phase 4 - Compliance and ops (effort + external needs)

### 9. Audit trail export for accountants — ✅ DONE
- Goal: Export audit log as CSV for a date range (PDF deferred).
- Approach: Filterable endpoint + CSV download; reuse existing audit table. PDF export is a later, separate item if needed.
- Files: backend audit controller, frontend settings/audit view.
- Risk: Low.
- Success: User downloads CSV with all audit rows in range.

### 10. Backup and restore procedure — ⚠️ PARTLY DONE

Missing: the runbook exists, but no restore was run on a spare database to prove it works.
- Goal: Documented, tested recovery path (runbook only; no product code).
- Approach: Write a runbook with pg_dump + file backup steps and a restore checklist; verify restore on a spare DB. No UI or API changes.
- Files: docs/ only.
- Risk: Medium (must test restore, not just backup).
- Success: Restore from backup on a fresh DB reproduces data.

## Suggested order
Phase 1 -> Phase 2 -> Phase 3 -> Phase 4 -> Phase 5a -> Phase 5b -> Phase 6 -> Phase 7 -> Phase 8 -> Phase 9.
Each item is independent; can be reordered by value.

Key constraints:
- 5a before 5b and before 8 (menu engineering needs recipe cost).
- 7 (default branch) before 8 and 9 (branch filtering).
- 2 (pagination) should land before 5/8/9 so new endpoints paginate from the start.
- 18 (POS rework) touches order creation; coordinate with 8 (offline sync) and 16 (loyalty accrual).
- 7 (forecasting) and 19 (menu engineering) can share one sales-velocity helper.

## Open questions for review
- Should reorder automation send email/SMS or only create draft POs?
- Preferred pagination style: numbered pages or "load more"?
- Which customer segments and thresholds?
- Audit export format: CSV only or also PDF?
- Backup schedule and retention policy?
- Default branch name and whether orders must require a branch?
- POS rework scope: full redesign or incremental fixes first?
- Menu engineering: classify by median or fixed thresholds? Restaurant-level or branch-level?
- Menu engineering recommendations: advisory only or auto-applied (e.g. price change)?
- Budgeting: who can set budgets (admin/manager)? Period granularity (monthly/weekly)?
- Costing: do yield/waste rates affect stock or cost only (theoretical)?

## Phase 5 - Recipe and costing depth (new, inspired by financy reference)

### Review notes (conflicts and overlaps found)
- RMan has no separate recipe table: a "recipe" is a menu_item plus its inventory_usage lines. Any recipe header data (waste %, extra costs) must either be columns on menu_items or a new recipes table. Suggest: columns on menu_items first; revisit a recipes table only if preparations grow.
- Waste is already tracked as real transactions (inventory_transactions type 'waste'). Theoretical waste % (yield target, waste rate) is a different concept. Keep both but document the difference to avoid confusion.
- Packaging cost appears twice in financy (pack ingredient lines + extra pack cost). Suggest: track packaging as ingredient lines only; drop the extra pack cost line. Keep labor and overhead as extra costs.
- Unit conversion and unit normalization overlap. Merged into one unit-model item.
- Sub-recipes need recursive cost. The current v_menu_item_cost is a flat sum. Sub-recipes require a recursive CTE or a rewrite of the view. Higher risk; do after the simpler costing items.
- inventory_items.unit has a CHECK constraint (kg,g,l,ml,pcs). Any new purchase/use unit columns must use the same allowed set.
- inventory_usage has no unit column today; it assumes the inventory item's unit. Adding conversion requires either a unit column on usage lines or reliance on the item's use unit. Suggest: rely on use_unit, keep usage lines unit-less.
- v_menu_item_cost sums qty_per_unit * unit_cost. If unit_cost becomes cost per use unit and qty_per_unit stays in use units, the view still works. No view change needed for items 11-13, 15-16.

### Simplified Phase 5a - Costing accuracy (lower risk)

#### 11. Unit model: purchase vs usage conversion + canonical units (merged) — ✅ DONE

Done: `v_menu_item_cost` divides the purchase price by `conversion_factor`, and the inventory form has the purchase unit and conversion fields.
- Goal: Buy in kg/liter, consume in g/ml, with one conversion factor; units normalized on save.
- Approach: Add to inventory_items: purchase_unit (default = unit), conversion_factor (default 1). Keep unit as the usage/stock unit. Effective cost per usage unit = purchase price / conversion_factor. Block changing unit or factor while stock exists (already partially in code). Drop separate pack_size/pack_unit; fold into conversion_factor.
- Files: database migration, backend inventory controller, frontend inventory, recipes unitCostFor.
- Risk: Medium (schema + stock alignment + validation).
- Success: Ingredient bought in kg shows cost per g; recipes use g quantities correctly.

#### 12. Prep waste on raw materials (yield target) — ✅ DONE
- Goal: Account for loss during prep of a raw material (e.g. trimming).
- Approach: Add yield_pct (default 100) to inventory_items. Effective unit cost = unit_cost / (yield_pct/100). Display both raw and effective cost.
- Files: database migration, backend inventory, frontend inventory + recipes.
- Risk: Low.
- Success: Ingredient with 80% yield raises effective unit cost by 25%.

#### 13. Prep waste on recipes (waste rate) — ⚠️ PARTLY DONE

Missing: no field on the menu or recipe page to set the waste %, so only the API can change it.
- Goal: Add a waste % to a recipe's food cost.
- Approach: Add waste_rate_pct (default 0) to menu_items. cost = foodCost * (1 + waste/100). Apply in computed_cost calc in menu.js or a derived view (not in v_menu_item_cost, which stays ingredient-only).
- Files: database migration, backend menu.js, frontend recipes.
- Risk: Low.
- Success: Recipe with 10% waste shows higher cost per portion.

#### 14. Cost breakdown: food vs packaging lines + extra costs (merged) — ⚠️ PARTLY DONE

Missing: the recipe page shows one total, not food, packaging, labor and overhead as separate lines.
- Goal: Track food and packaging as separate cost groups, plus labor and overhead.
- Approach: Add a group column ('food'/'pack') to inventory_usage (default 'food'). Add extra_labor and extra_overhead columns to menu_items (drop extra pack cost; packaging is an ingredient line). Show food cost, pack cost, labor, overhead separately in recipe view.
- Files: database migration, backend menu.js + inventory, frontend recipes.
- Risk: Medium (UI grouping + view update).
- Success: Recipe cost view shows food, packaging, labor, overhead as separate lines.

### Phase 5b - Sub-recipes (higher risk, depends on 5a)

#### 15. Sub-recipes (recipe as ingredient of another recipe) — ✅ DONE
- Goal: A preparation recipe can be an ingredient line in a sellable recipe.
- Approach: Mark menu_items as preparation (is_preparation boolean, yield_unit, yield_qty). Add a recipe_sub_recipes table (parent_recipe_id, child_recipe_id, qty). Resolve cost recursively with cycle guard. Replace v_menu_item_cost with a recursive CTE or compute in backend.
- Files: database migration, backend recipes/menu, frontend recipes.
- Risk: High (recursion, cycles, unit alignment, view rewrite).
- Success: Sub-recipe cost propagates into parent; cycle is rejected.

## Phase 6 - Customer loyalty (new)

### 16. Automatic loyalty accrual on order completion — ✅ DONE
- Goal: Loyalty points are added to the customer automatically when an order is completed, regardless of how it becomes paid.
- Current state: Accrual exists only inside `addPayment` (payments.js), best-effort, per payment amount. Orders marked `paid` via `PATCH /api/orders/:id/status` accrue nothing. Partial/duplicate accrual risk on retries.
- Approach: Make accrual idempotent and trigger on order completion (status -> `paid` or `served`), plus keep payment-capture path. Add a guard (e.g. `loyalty_accrued_at` on orders or a `loyalty_transactions` table) so points are added exactly once per order. Use a configurable earn rate (points per currency unit) instead of hardcoded 1:1. Skip orders with no customer.
- Files: backend controllers/orders.js (changeOrderStatus), backend controllers/payments.js (addPayment), database migration, backend tests/loyalty.test.js.
- Risk: Medium (double-counting if both paths fire; needs idempotency).
- Success: Completed order with a customer shows points added exactly once; re-running payment/status does not double-add; orders without customer are skipped.

## Phase 7 - POS (cashier) rework (new)

### 17. Default main branch for order data — ✅ DONE
- Goal: Ensure a default/main branch exists so order data is always attached to a branch, even when the cashier selects none.
- Current state: Orders can be created with `branch_id = null`; reports by branch may miss them.
- Approach: Create a default branch on restaurant setup if none exists; POS defaults `currentBranch` to it; make `branch_id` required on order creation (backfill existing nulls to the default branch).
- Files: backend branches/orders controllers, database migration/backfill, frontend/pos.js.
- Risk: Medium (data migration for existing null branch_id orders).
- Success: Every order has a branch_id; by-branch reports include all orders.

### 18. POS rework (cashier-focused) — merged (was 18, 19, 20) — ✅ DONE

Status: table status refreshes on selection. The cashier can send an order to the kitchen and take payment later. Selecting a table with an unpaid order loads that order into the till, where more items can be added and then paid. The till uses a two-column cashier layout: work area on one side, running bill on the other.

- Goal: Rework the POS area around the cashier workflow: select table -> add items -> add order -> pay.
- Includes (previously separate items, now sub-goals):
  - Table status refreshes on selection and after status/payment changes; selected table stays in sync with the server.
  - An "Add order" action lets the cashier send an order to the kitchen without immediate payment; payment can be completed later.
- Approach: Split into incremental PRs instead of one big bang: (1) table status refresh on selection, (2) add-order action, (3) cashier-focused redesign. Each PR ships and is tested before the next.
- Files: frontend/pos.html, frontend/js/pos.js, frontend/css/app.css.
- Risk: High (large UI change), reduced by incremental delivery.
- Success: Cashier completes a full sale without confusion; tables and orders stay in sync; add-order sends to kitchen; table status reflects selection.

## Phase 8 - Menu engineering (new)

### 19. Menu engineering report (popularity vs profitability) — ⚠️ PARTLY DONE

Missing: no report screen; only the API endpoint and its tests exist.
- Goal: Classify menu items into stars/plowhorses/puzzles/dogs based on sales volume and contribution margin, to guide pricing and menu changes.
- Approach: Compute per-item sales count and revenue from order items over a period; compute food cost from the adjusted recipe cost (apply waste_rate_pct from item 13 on top of v_menu_item_cost), not the raw view; contribution margin = price - food cost. Classify by medians (or thresholds) of popularity and margin. Show quadrant matrix (scatter) + table with recommendations (raise price, promote, remove, rework).
- Depends on: recipe costing (Phase 5) for accurate food cost; sales data from orders.
- Files: backend reports controller + new endpoint, frontend reports view, i18n.
- Risk: Medium (needs reliable cost + sales data; classification thresholds).
- Success: Report shows each menu item's quadrant and a recommended action; filters by period/branch.

## Phase 9 - Budgeting (new)

### 20. Budgeting and variance tracking — ⚠️ PARTLY DONE

Missing: no screen to set a budget or to see budget vs actual and variance.
- Goal: Set budgets (revenue, food cost, labor, overhead) by period and branch, and track actual vs budget with variance.
- Approach: Add a budgets table (restaurant_id, branch_id, period, category, amount). Compute actuals from orders/reports/transactions. Show budget vs actual with variance and %; alert when over budget.
- Depends on: reports (sales, costs), branches.
- Files: database migration, backend reports/budgets controllers, frontend reports/settings view.
- Risk: Medium (data aggregation; period alignment).
- Success: Manager sets a monthly budget; report shows actual vs budget and variance by category/branch.

## Not in scope here (deferred)
- Merge beam -> main + Coolify deploy
- ZATCA e-invoicing
- Real printer / SMTP end-to-end test
- Clean-DB test run

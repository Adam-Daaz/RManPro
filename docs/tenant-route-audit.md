# Tenant route audit (generated)

Run `npm run audit:routes` in `backend/` to rebuild. Phase 4 of
`plan-tenant-isolation.md`. Surfaces that are not HTTP routes are in
`docs/tenant-surfaces.md`.

Across 32 mounted routers: **284 handlers**.

| Fact | Count |
|---|---|
| Routes without `authenticateToken` | 7 |
| Routes that read an id from params, query or body | 74 |
| Handlers with no mention of `restaurant_id`/`restaurantId` | 45 |

A handler with no mention of the tenant id is not automatically wrong: it may
call a helper that scopes, or work only on the signed-in user. It is the first
list to read in Phase 4 and the first to test in Stage B.

## Routes without authentication

| Method | Path | Handler | Tenant source |
|---|---|---|---|
| POST | `/api/aggregators/:provider/orders` | intakeOrder | params.provider |
| POST | `/api/auth/login` | login | none |
| POST | `/api/auth/refresh` | refresh | none |
| GET | `/api/demo/status` | publicStatus | none |
| GET | `/api/menu/public` | publicMenu | query.restaurant, query.restaurant_id, query.table, query.table_id |
| POST | `/api/orders/public` | createPublicOrder | none |
| GET | `/api/orders/public/:id` | publicOrderStatus | params.id |

## Handlers with no tenant id

| Method | Path | Roles | Handler | Input ids |
|---|---|---|---|---|
| PATCH | `/api/auth/theme` | any signed-in | updateTheme `src/controllers/auth.js:279` | body.theme |
| POST | `/api/auth/refresh` | any signed-in | refresh `src/controllers/auth.js:232` | none |
| POST | `/api/auth/logout` | any signed-in | logout `src/controllers/auth.js:262` | none |
| POST | `/api/auth/mfa/enroll` | any signed-in | enroll `src/controllers/mfa.js:17` | none |
| POST | `/api/auth/mfa/verify` | any signed-in | verifyEnrollment `src/controllers/mfa.js:36` | none |
| POST | `/api/auth/mfa/disable` | any signed-in | disable `src/controllers/mfa.js:77` | none |
| GET | `/api/auth/devices` | any signed-in | listDevices `src/controllers/mfa.js:126` | none |
| DELETE | `/api/auth/devices/:id` | any signed-in | revokeDevice `src/controllers/mfa.js:136` | none |
| GET | `/api/demo/status` | any signed-in | publicStatus `src/controllers/demo.js:18` | none |
| GET | `/api/settings/email-schedules` | admin, manager | (inline) `:0` | (handler not found) |
| POST | `/api/settings/email-schedules` | admin, manager | (inline) `:0` | (handler not found) |
| PATCH | `/api/settings/email-schedules/:id` | admin, manager | (inline) `:0` | (handler not found) |
| DELETE | `/api/settings/email-schedules/:id` | admin, manager | (inline) `:0` | (handler not found) |
| POST | `/api/settings/email-schedules/:id/run` | admin, manager | (inline) `:0` | (handler not found) |
| GET | `/api/inventory/materials/import/template` | admin, manager | importMaterialsTemplate `src/controllers/inventory.js:3346` | none |
| GET | `/api/cancel-reasons` | admin, manager, cashier, waiter, chef | (inline) `:0` | (handler not found) |
| POST | `/api/cancel-reasons` | admin, manager | (inline) `:0` | (handler not found) |
| PATCH | `/api/cancel-reasons/:id` | admin, manager | (inline) `:0` | (handler not found) |
| GET | `/api/checklists` | admin, manager, cashier, waiter, chef | (inline) `:0` | (handler not found) |
| POST | `/api/checklists/:id/items` | admin, manager | (inline) `:0` | (handler not found) |
| PATCH | `/api/checklists/items/:itemId` | admin, manager | (inline) `:0` | (handler not found) |
| DELETE | `/api/checklists/items/:itemId` | admin, manager | (inline) `:0` | (handler not found) |
| GET | `/api/checklists/shift/:shiftId` | admin, manager, cashier, waiter, chef | (inline) `:0` | (handler not found) |
| PATCH | `/api/checklists/runs/:runId/items/:itemId` | admin, manager, cashier, waiter, chef | (inline) `:0` | (handler not found) |
| POST | `/api/checklists/runs/:runId/complete` | admin, manager, cashier, waiter, chef | (inline) `:0` | (handler not found) |
| GET | `/api/recipes/import/template` | admin, manager | recipeImportTemplate `src/controllers/recipes.js:1475` | none |
| POST | `/api/invoices/zatca/csr` | admin, manager | generateCsrEndpoint `src/controllers/invoices.js:670` | none |
| POST | `/api/invoices/process-retries` | admin, manager | async `:0` | (handler not found) |
| GET | `/api/orders/public/:id` | any signed-in | publicOrderStatus `src/controllers/orders.js:1970` | params.id |
| GET | `/api/production-units/settings` | admin, manager, cashier, waiter, chef | (inline) `:0` | (handler not found) |
| PATCH | `/api/production-units/settings` | admin, manager | (inline) `:0` | (handler not found) |
| GET | `/api/production-units/resolve` | admin, manager | (inline) `:0` | (handler not found) |
| GET | `/api/production-units` | admin, manager, cashier, waiter, chef | (inline) `:0` | (handler not found) |
| POST | `/api/production-units` | admin, manager | (inline) `:0` | (handler not found) |
| PATCH | `/api/production-units/:id` | admin, manager | (inline) `:0` | (handler not found) |
| DELETE | `/api/production-units/:id` | admin, manager | (inline) `:0` | (handler not found) |
| GET | `/api/settings/smtp` | admin | (inline) `:0` | (handler not found) |
| PATCH | `/api/settings/smtp` | admin | (inline) `:0` | (handler not found) |
| GET | `/api/settings/alerts` | admin, manager | (inline) `:0` | (handler not found) |
| PATCH | `/api/settings/alerts` | admin, manager | (inline) `:0` | (handler not found) |
| POST | `/api/settings/alerts/run` | admin, manager | (inline) `:0` | (handler not found) |
| POST | `/api/settings/alerts/test` | admin, manager | (inline) `:0` | (handler not found) |
| GET | `/api/settings/currency` | admin, manager | (inline) `:0` | (handler not found) |
| PATCH | `/api/settings/currency` | admin, manager | (inline) `:0` | (handler not found) |
| GET | `/api/shifts/:id/orders` | admin, manager, cashier | shiftOrders `src/controllers/shifts.js:363` | none |

## Every route

| # | Method | Path | Auth | Roles | Input ids | Handler | Tenant id |
|---|---|---|---|---|---|---|---|
| 1 | GET | `/api/audit` | token | admin, manager | query.format, query.from, query.limit, query.offset, query.to | listAudit | yes |
| 2 | POST | `/api/aggregators/:provider/orders` | **public** | any signed-in | params.provider | intakeOrder | yes |
| 3 | GET | `/api/aggregators` | token | admin, manager | — | listChannels | yes |
| 4 | POST | `/api/aggregators` | token | admin, manager | — | createChannel | yes |
| 5 | PATCH | `/api/aggregators/:id` | token | admin, manager | params.id | updateChannel | yes |
| 6 | GET | `/api/aggregators/:id/map` | token | admin, manager | params.id | listMap | yes |
| 7 | PUT | `/api/aggregators/:id/map` | token | admin, manager | params.id | mapItem | yes |
| 8 | GET | `/api/aggregators/orders/log` | token | admin, manager | — | listAggregatorOrders | yes |
| 9 | GET | `/api/branches` | token | any signed-in | — | listBranches | yes |
| 10 | POST | `/api/branches` | token | admin | — | createBranch | yes |
| 11 | PATCH | `/api/branches/:id` | token | admin, manager | — | updateBranch | yes |
| 12 | GET | `/api/branches/:id/settings` | token | any signed-in | — | getBranchSettings | yes |
| 13 | PATCH | `/api/branches/:id/settings` | token | admin, manager | — | updateBranchSettings | yes |
| 14 | GET | `/api/budgets` | token | admin, manager | — | listBudgets | yes |
| 15 | POST | `/api/budgets` | token | admin, manager | — | upsertBudget | yes |
| 16 | DELETE | `/api/budgets/:id` | token | admin, manager | — | deleteBudget | yes |
| 17 | GET | `/api/budgets/variance` | token | admin, manager | query.branch_id, query.period | budgetVariance | yes |
| 18 | POST | `/api/auth/login` | **public** | any signed-in | — | login | yes |
| 19 | GET | `/api/auth/me` | token | any signed-in | — | me | yes |
| 20 | PATCH | `/api/auth/theme` | token | any signed-in | body.theme | updateTheme | **no** |
| 21 | POST | `/api/auth/refresh` | **public** | any signed-in | — | refresh | **no** |
| 22 | POST | `/api/auth/logout` | token | any signed-in | — | logout | **no** |
| 23 | POST | `/api/auth/mfa/enroll` | token | any signed-in | — | enroll | **no** |
| 24 | POST | `/api/auth/mfa/verify` | token | any signed-in | — | verifyEnrollment | **no** |
| 25 | POST | `/api/auth/mfa/disable` | token | any signed-in | — | disable | **no** |
| 26 | GET | `/api/auth/devices` | token | any signed-in | — | listDevices | **no** |
| 27 | DELETE | `/api/auth/devices/:id` | token | any signed-in | — | revokeDevice | **no** |
| 28 | GET | `/api/customers` | token | any signed-in | — | listCustomers | yes |
| 29 | GET | `/api/customers/insights` | token | admin, manager | — | customerInsightsAggregate | yes |
| 30 | GET | `/api/customers/:id` | token | any signed-in | — | getCustomer | yes |
| 31 | GET | `/api/customers/:id/orders` | token | any signed-in | — | getCustomerOrders | yes |
| 32 | GET | `/api/customers/:id/insights` | token | any signed-in | — | customerInsights | yes |
| 33 | POST | `/api/customers/:id/loyalty/redeem` | token | cashier, manager, admin | — | redeemLoyalty | yes |
| 34 | POST | `/api/customers` | token | any signed-in | — | createCustomer | yes |
| 35 | PATCH | `/api/customers/:id` | token | any signed-in | — | updateCustomer | yes |
| 36 | POST | `/api/customers/:id/loyalty` | token | cashier, manager, admin | — | adjustLoyalty | yes |
| 37 | GET | `/api/delivery/orders` | token | admin, manager, cashier | — | listDeliveryOrders | yes |
| 38 | GET | `/api/delivery/orders/:id` | token | admin, manager, cashier | — | getDeliveryOrder | yes |
| 39 | GET | `/api/delivery/drivers` | token | cashier, manager, admin | — | listDrivers | yes |
| 40 | GET | `/api/delivery/my-orders` | token | any signed-in | — | myDeliveryOrders | yes |
| 41 | POST | `/api/delivery/:id/assign` | token | cashier, manager, admin | — | assignDriver | yes |
| 42 | PATCH | `/api/delivery/:id/status` | token | admin, manager, cashier, driver | — | updateDeliveryStatus | yes |
| 43 | GET | `/api/demo/status` | **public** | any signed-in | — | publicStatus | **no** |
| 44 | POST | `/api/demo/wipe` | token | admin | — | wipe | yes |
| 45 | GET | `/api/dashboard/overview` | token | admin, manager | — | overview | yes |
| 46 | GET | `/api/dashboard/recent-orders` | token | admin, manager | — | recentOrders | yes |
| 47 | POST | `/api/discounts` | token | admin, manager, cashier | — | createDiscount | yes |
| 48 | GET | `/api/discounts` | token | admin, manager, cashier, waiter | — | listDiscounts | yes |
| 49 | GET | `/api/discounts/validate` | token | admin, manager, cashier | — | validateDiscountCode | yes |
| 50 | POST | `/api/orders/:id/discounts` | token | admin, manager, cashier | — | applyDiscount | yes |
| 51 | DELETE | `/api/orders/:id/discounts/:rowId` | token | admin, manager, cashier | — | removeDiscount | yes |
| 52 | PATCH | `/api/discounts/:id` | token | admin, manager | — | updateDiscount | yes |
| 53 | DELETE | `/api/discounts/:id` | token | admin, manager | — | deleteDiscount | yes |
| 54 | POST | `/api/promotions/preview` | token | admin, manager, cashier, waiter | — | previewPromotions | yes |
| 55 | POST | `/api/orders/:id/promotions/auto-apply` | token | admin, manager, cashier | params.id | autoApplyPromotions | yes |
| 56 | GET | `/api/settings/email-schedules` | token | admin, manager | (handler not found) | (inline) | **no** |
| 57 | POST | `/api/settings/email-schedules` | token | admin, manager | (handler not found) | (inline) | **no** |
| 58 | PATCH | `/api/settings/email-schedules/:id` | token | admin, manager | (handler not found) | (inline) | **no** |
| 59 | DELETE | `/api/settings/email-schedules/:id` | token | admin, manager | (handler not found) | (inline) | **no** |
| 60 | POST | `/api/settings/email-schedules/:id/run` | token | admin, manager | (handler not found) | (inline) | **no** |
| 61 | GET | `/api/inventory/suppliers` | token | admin, manager | — | listSuppliers | yes |
| 62 | POST | `/api/inventory/suppliers` | token | admin, manager | — | createSupplier | yes |
| 63 | PATCH | `/api/inventory/suppliers/:id` | token | admin, manager | params.id | updateSupplier | yes |
| 64 | GET | `/api/inventory/supplier-prices` | token | admin, manager | query.limit | listSupplierPrices | yes |
| 65 | GET | `/api/inventory` | token | admin, manager | query.alert, query.branch, query.branch_id, query.category_id, query.limit, query.material_type, query.offset, query.order, query.q, query.search, query.sort, query.status | listInventory | yes |
| 66 | POST | `/api/inventory` | token | admin, manager | — | createInventoryItem | yes |
| 67 | GET | `/api/inventory/stock` | token | admin, manager | query.branch, query.branch_id, query.item_id | listStock | yes |
| 68 | PATCH | `/api/inventory/stock` | token | admin, manager | — | updateStockSettings | yes |
| 69 | PUT | `/api/inventory/stock` | token | admin, manager | — | updateStockSettings | yes |
| 70 | GET | `/api/inventory${base}/:id` | token | admin, manager | — | getInventoryTransfer | yes |
| 71 | POST | `/api/inventory${base}/:id/receive` | token | admin, manager | — | receiveInventoryTransfer | yes |
| 72 | POST | `/api/inventory${base}/:id/complete` | token | admin, manager | — | receiveInventoryTransfer | yes |
| 73 | POST | `/api/inventory${base}/:id/cancel` | token | admin, manager | — | cancelInventoryTransfer | yes |
| 74 | DELETE | `/api/inventory${base}/:id` | token | admin, manager | — | cancelInventoryTransfer | yes |
| 75 | GET | `/api/inventory/counts` | token | admin, manager | query.branch, query.branch_id, query.status | listInventoryCounts | yes |
| 76 | POST | `/api/inventory/counts` | token | admin, manager | — | createInventoryCount | yes |
| 77 | GET | `/api/inventory/counts/:id` | token | admin, manager | — | getInventoryCount | yes |
| 78 | PATCH | `/api/inventory/counts/:id` | token | admin, manager | — | updateInventoryCount | yes |
| 79 | POST | `/api/inventory/counts/:id/post` | token | admin, manager | — | postInventoryCount | yes |
| 80 | POST | `/api/inventory/counts/:id/cancel` | token | admin, manager | — | cancelInventoryCount | yes |
| 81 | GET | `/api/inventory/alerts` | token | admin, manager | query.branch, query.branch_id | listLowStockAlerts | yes |
| 82 | GET | `/api/inventory/transactions` | token | admin, manager | params.item_id, query.from, query.limit, query.offset, query.to | listInventoryTransactions | yes |
| 83 | POST | `/api/inventory/transactions` | token | admin, manager | — | recordInventoryTransaction | yes |
| 84 | GET | `/api/inventory/usage` | token | admin, manager | — | listInventoryUsage | yes |
| 85 | POST | `/api/inventory/usage` | token | admin, manager | body.group_type | createInventoryUsage | yes |
| 86 | DELETE | `/api/inventory/usage/:id` | token | admin, manager | — | deleteInventoryUsage | yes |
| 87 | GET | `/api/inventory/expiring` | token | admin, manager | query.branch, query.branch_id, query.days | listExpiringItems | yes |
| 88 | GET | `/api/inventory/lots` | token | admin, manager | query.branch, query.branch_id, query.include_empty | listLots | yes |
| 89 | POST | `/api/inventory/expire` | token | admin, manager | — | expireLots | yes |
| 90 | GET | `/api/inventory/reorder` | token | admin, manager | query.branch, query.branch_id | listReorderItems | yes |
| 91 | POST | `/api/inventory/reorder/run` | token | admin, manager | — | runReorderCheck | yes |
| 92 | GET | `/api/inventory/forecast` | token | admin, manager | query.branch, query.branch_id, query.days | inventoryForecast | yes |
| 93 | GET | `/api/inventory/suggestions` | token | admin, manager | — | inventorySuggestions | yes |
| 94 | POST | `/api/inventory/suggestions/order` | token | admin, manager | — | createSuggestionsOrder | yes |
| 95 | GET | `/api/inventory/purchase-orders` | token | admin, manager | query.branch, query.branch_id | listPurchaseOrders | yes |
| 96 | POST | `/api/inventory/purchase-orders` | token | admin, manager | — | createPurchaseOrder | yes |
| 97 | GET | `/api/inventory/purchase-orders/:id` | token | admin, manager | — | getPurchaseOrder | yes |
| 98 | POST | `/api/inventory/purchase-orders/:id/receive` | token | admin, manager | — | receivePurchaseOrder | yes |
| 99 | GET | `/api/inventory/supplier-performance` | token | admin, manager | — | supplierPerformance | yes |
| 100 | GET | `/api/inventory/materials` | token | admin, manager | query.alert, query.branch, query.branch_id, query.category_id, query.limit, query.material_type, query.offset, query.order, query.q, query.search, query.sort, query.status | listInventory | yes |
| 101 | POST | `/api/inventory/materials` | token | admin, manager | — | createInventoryItem | yes |
| 102 | GET | `/api/inventory/materials/import/template` | token | admin, manager | — | importMaterialsTemplate | **no** |
| 103 | POST | `/api/inventory/materials/import` | token | admin, manager | — | importMaterials | yes |
| 104 | GET | `/api/inventory/materials/kpi` | token | admin, manager | — | materialsKpi | yes |
| 105 | GET | `/api/inventory/materials/:item_id/movements` | token | admin, manager | params.item_id, query.from, query.limit, query.offset, query.to | listInventoryTransactions | yes |
| 106 | PATCH | `/api/inventory/materials/:id` | token | admin, manager | params.id | updateInventoryItem | yes |
| 107 | DELETE | `/api/inventory/materials/:id` | token | admin, manager | params.id | deleteInventoryItem | yes |
| 108 | DELETE | `/api/inventory/:id` | token | admin, manager | params.id | deleteInventoryItem | yes |
| 109 | GET | `/api/inventory/waste/report` | token | admin, manager | query.branch_id, query.from, query.to | wasteReport | yes |
| 110 | GET | `/api/inventory/categories` | token | admin, manager | — | listInventoryCategories | yes |
| 111 | POST | `/api/inventory/categories` | token | admin, manager | — | createInventoryCategory | yes |
| 112 | DELETE | `/api/inventory/categories/:id` | token | admin, manager | params.id | deleteInventoryCategory | yes |
| 113 | PATCH | `/api/inventory/:id` | token | admin, manager | params.id | updateInventoryItem | yes |
| 114 | GET | `/api/cancel-reasons` | token | admin, manager, cashier, waiter, chef | (handler not found) | (inline) | **no** |
| 115 | POST | `/api/cancel-reasons` | token | admin, manager | (handler not found) | (inline) | **no** |
| 116 | PATCH | `/api/cancel-reasons/:id` | token | admin, manager | (handler not found) | (inline) | **no** |
| 117 | GET | `/api/checklists` | token | admin, manager, cashier, waiter, chef | (handler not found) | (inline) | **no** |
| 118 | POST | `/api/checklists/:id/items` | token | admin, manager | (handler not found) | (inline) | **no** |
| 119 | PATCH | `/api/checklists/items/:itemId` | token | admin, manager | (handler not found) | (inline) | **no** |
| 120 | DELETE | `/api/checklists/items/:itemId` | token | admin, manager | (handler not found) | (inline) | **no** |
| 121 | GET | `/api/checklists/shift/:shiftId` | token | admin, manager, cashier, waiter, chef | (handler not found) | (inline) | **no** |
| 122 | PATCH | `/api/checklists/runs/:runId/items/:itemId` | token | admin, manager, cashier, waiter, chef | (handler not found) | (inline) | **no** |
| 123 | POST | `/api/checklists/runs/:runId/complete` | token | admin, manager, cashier, waiter, chef | (handler not found) | (inline) | **no** |
| 124 | GET | `/api/recipes` | token | admin, manager | query.alert, query.category_id, query.ingredient_id, query.kind, query.q, query.search, query.sort, query.status, query.type | listRecipes | yes |
| 125 | POST | `/api/recipes` | token | admin, manager | — | createRecipe | yes |
| 126 | GET | `/api/recipes/targets` | token | admin, manager | — | getRecipeTargets | yes |
| 127 | PATCH | `/api/recipes/targets` | token | admin, manager | — | updateRecipeTargets | yes |
| 128 | GET | `/api/recipes/categories` | token | admin, manager | — | listRecipeCategories | yes |
| 129 | POST | `/api/recipes/categories` | token | admin, manager | — | createRecipeCategory | yes |
| 130 | PATCH | `/api/recipes/categories/:id` | token | admin, manager | params.id | updateRecipeCategory | yes |
| 131 | DELETE | `/api/recipes/categories/:id` | token | admin, manager | params.id | deleteRecipeCategory | yes |
| 132 | GET | `/api/recipes/options` | token | admin, manager | — | getRecipeOptions | yes |
| 133 | GET | `/api/recipes/sales-mix` | token | admin, manager | — | getSalesMix | yes |
| 134 | GET | `/api/recipes/purchase-plan` | token | admin, manager | — | getPurchasePlan | yes |
| 135 | GET | `/api/recipes/waste-report` | token | admin, manager | — | getWasteReport | yes |
| 136 | GET | `/api/recipes/import/template` | token | admin, manager | — | recipeImportTemplate | **no** |
| 137 | POST | `/api/recipes/import/preview` | token | admin, manager | — | previewRecipeImport | yes |
| 138 | POST | `/api/recipes/import/commit` | token | admin, manager | — | commitRecipeImport | yes |
| 139 | GET | `/api/recipes/:id/history` | token | admin, manager | params.id, query.limit | getRecipeHistory | yes |
| 140 | POST | `/api/recipes/:id/apply-price` | token | admin, manager | params.id | applySuggestedPrice | yes |
| 141 | GET | `/api/recipes/:id` | token | admin, manager | params.id | getRecipe | yes |
| 142 | PATCH | `/api/recipes/:id` | token | admin, manager | params.id | updateRecipe | yes |
| 143 | DELETE | `/api/recipes/:id` | token | admin, manager | params.id | deleteRecipe | yes |
| 144 | GET | `/api/recipes/:id/cost` | token | admin, manager | params.id | getRecipeCost | yes |
| 145 | GET | `/api/recipes/:id/pdf` | token | admin, manager | params.id | exportRecipePdf | yes |
| 146 | GET | `/api/invoices` | token | admin, manager, cashier | — | listInvoices | yes |
| 147 | GET | `/api/invoices/:id/qr` | token | admin, manager, cashier | — | getQr | yes |
| 148 | GET | `/api/invoices/:id/deliveries` | token | admin, manager, cashier | — | listReceiptDeliveries | yes |
| 149 | POST | `/api/invoices/:id/retry` | token | admin, manager | — | retrySubmission | yes |
| 150 | GET | `/api/invoices/zatca/status` | token | admin, manager | — | zatcaStatus | yes |
| 151 | POST | `/api/invoices/zatca/onboard` | token | admin, manager | — | onboardCsid | yes |
| 152 | POST | `/api/invoices/zatca/onboard/production` | token | admin, manager | — | onboardProductionCsid | yes |
| 153 | POST | `/api/invoices/zatca/csr` | token | admin, manager | — | generateCsrEndpoint | **no** |
| 154 | POST | `/api/invoices/process-retries` | token | admin, manager | (handler not found) | async | **no** |
| 155 | GET | `/api/menu/public` | **public** | any signed-in | query.restaurant, query.restaurant_id, query.table, query.table_id | publicMenu | yes |
| 156 | GET | `/api/menu` | token | any signed-in | — | listMenu | yes |
| 157 | POST | `/api/menu/categories` | token | manager, admin | — | createCategory | yes |
| 158 | PATCH | `/api/menu/categories/:id` | token | manager, admin | — | updateCategory | yes |
| 159 | DELETE | `/api/menu/categories/:id` | token | manager, admin | — | deleteCategory | yes |
| 160 | POST | `/api/menu/items` | token | manager, admin | — | createMenuItem | yes |
| 161 | PATCH | `/api/menu/items/:id` | token | manager, admin | — | updateMenuItem | yes |
| 162 | DELETE | `/api/menu/items/:id` | token | manager, admin | — | deleteMenuItem | yes |
| 163 | GET | `/api/menu/prep-estimates` | token | admin, manager, cashier, waiter, chef | query.days | prepEstimates | yes |
| 164 | GET | `/api/menu/margin-alerts` | token | manager, admin | query.status | listAlerts | yes |
| 165 | POST | `/api/menu/margin-check` | token | manager, admin | — | runCheck | yes |
| 166 | PATCH | `/api/menu/margin-alerts/:id/resolve` | token | manager, admin | — | resolveAlert | yes |
| 167 | PATCH | `/api/menu/items/:id/availability` | token | admin, manager, cashier, waiter, chef | — | setItemAvailability | yes |
| 168 | GET | `/api/menu/modifier-groups` | token | any signed-in | — | listModifierGroups | yes |
| 169 | POST | `/api/menu/modifier-groups` | token | admin, manager | — | createModifierGroup | yes |
| 170 | PATCH | `/api/menu/modifier-groups/:id` | token | admin, manager | — | updateModifierGroup | yes |
| 171 | DELETE | `/api/menu/modifier-groups/:id` | token | admin, manager | — | deleteModifierGroup | yes |
| 172 | POST | `/api/menu/modifier-groups/:id/modifiers` | token | admin, manager | — | addModifierOption | yes |
| 173 | PATCH | `/api/menu/modifiers/:id` | token | admin, manager | — | updateModifierOption | yes |
| 174 | GET | `/api/menu/items/:id/modifiers` | token | any signed-in | — | getItemModifiers | yes |
| 175 | GET | `/api/menu/items/:id/modifier-groups` | token | any signed-in | — | getItemModifierGroups | yes |
| 176 | PUT | `/api/menu/items/:id/modifier-groups` | token | admin, manager | — | setItemModifierGroups | yes |
| 177 | POST | `/api/menu/items/:id/combo` | token | admin, manager | — | addComboComponent | yes |
| 178 | GET | `/api/monitoring/overview` | token | admin, manager | — | overview | yes |
| 179 | GET | `/api/monitoring/errors` | token | admin, manager | query.limit, query.resolved | listErrors | yes |
| 180 | POST | `/api/monitoring/errors/resolve` | token | admin, manager | — | resolveErrors | yes |
| 181 | POST | `/api/orders/public` | **public** | any signed-in | — | createPublicOrder | yes |
| 182 | GET | `/api/orders/public/:id` | **public** | any signed-in | params.id | publicOrderStatus | **no** |
| 183 | GET | `/api/orders` | token | admin, manager, cashier, waiter, chef | query.limit, query.offset, query.order_type, query.since, query.table_id, query.unit, query.unpaid | listOrders | yes |
| 184 | POST | `/api/orders` | token | admin, manager, cashier, waiter | — | createOrder | yes |
| 185 | POST | `/api/orders/:id/items` | token | admin, manager, cashier, waiter | body.items, params.id | addOrderItems | yes |
| 186 | PATCH | `/api/orders/:id/items/status` | token | admin, manager, cashier, waiter, chef | params.id | changeItemsStatus | yes |
| 187 | PATCH | `/api/orders/:id/items/:itemId/status` | token | admin, manager, cashier, waiter, chef | params.id, params.itemId | changeItemStatus | yes |
| 188 | POST | `/api/orders/:id/items/:itemId/cancel` | token | admin, manager, cashier, waiter, chef | body.source, params.id, params.itemId | cancelOrderItem | yes |
| 189 | PATCH | `/api/orders/:id/status` | token | admin, manager, cashier, waiter, chef | body.disposition, body.expected_version, body.version | changeOrderStatus | yes |
| 190 | GET | `/api/orders/:id/status-history` | token | admin, manager, cashier, waiter, chef | — | getOrderStatusHistory | yes |
| 191 | GET | `/api/orders/:id/invoice` | token | admin, manager, cashier | — | getInvoice | yes |
| 192 | POST | `/api/orders/:id/invoice/issue` | token | admin, manager, cashier | — | issueInvoice | yes |
| 193 | POST | `/api/orders/:id/invoice/email` | token | admin, manager, cashier | params.id | emailOrderInvoice | yes |
| 194 | POST | `/api/orders/:id/credit-note` | token | admin, manager | params.id | createCreditNote | yes |
| 195 | POST | `/api/orders/:id/loyalty/redeem` | token | cashier, manager, admin | — | redeemLoyalty | yes |
| 196 | POST | `/api/orders/:id/lock` | token | admin, manager, cashier, waiter, chef | params.id | lockOrder | yes |
| 197 | DELETE | `/api/orders/:id/lock` | token | admin, manager, cashier, waiter, chef | params.id | unlockOrder | yes |
| 198 | POST | `/api/orders/:id/payments` | token | admin, manager, cashier | — | addPayment | yes |
| 199 | GET | `/api/orders/:id/payments` | token | admin, manager, cashier | — | getPayments | yes |
| 200 | POST | `/api/orders/:id/refund` | token | admin, manager, cashier | — | createRefund | yes |
| 201 | GET | `/api/refunds` | token | admin, manager, cashier | — | listRefunds | yes |
| 202 | PATCH | `/api/refunds/:id/approve` | token | admin, manager | — | approveRefund | yes |
| 203 | POST | `/api/orders/:id/splits` | token | admin, manager, cashier | — | createSplit | yes |
| 204 | GET | `/api/orders/:id/splits` | token | admin, manager, cashier, waiter | — | listSplits | yes |
| 205 | POST | `/api/orders/:id/splits/:splitId/pay` | token | admin, manager, cashier | — | paySplit | yes |
| 206 | DELETE | `/api/orders/:id/splits/:splitId` | token | admin, manager, cashier | — | cancelSplit | yes |
| 207 | POST | `/api/print/jobs` | token | any signed-in | — | createPrintJob | yes |
| 208 | GET | `/api/print/health` | token | admin, manager, cashier, chef | — | printHealth | yes |
| 209 | GET | `/api/print/recovery` | token | admin, manager, cashier, chef | query.stale_minutes | listPrintRecovery | yes |
| 210 | POST | `/api/print/recovery` | token | admin, manager, cashier | — | recoverPrintJobs | yes |
| 211 | GET | `/api/print/jobs` | token | admin, manager, cashier, chef | — | listPrintJobs | yes |
| 212 | GET | `/api/print/jobs/:id` | token | admin, manager, cashier, chef | — | getPrintJob | yes |
| 213 | PATCH | `/api/print/jobs/:id` | token | admin, manager, cashier | — | updatePrintJob | yes |
| 214 | POST | `/api/print/jobs/:id/retry` | token | admin, manager, cashier | — | retryPrintJob | yes |
| 215 | GET | `/api/production-units/settings` | token | admin, manager, cashier, waiter, chef | (handler not found) | (inline) | **no** |
| 216 | PATCH | `/api/production-units/settings` | token | admin, manager | (handler not found) | (inline) | **no** |
| 217 | GET | `/api/production-units/resolve` | token | admin, manager | (handler not found) | (inline) | **no** |
| 218 | GET | `/api/production-units` | token | admin, manager, cashier, waiter, chef | (handler not found) | (inline) | **no** |
| 219 | POST | `/api/production-units` | token | admin, manager | (handler not found) | (inline) | **no** |
| 220 | PATCH | `/api/production-units/:id` | token | admin, manager | (handler not found) | (inline) | **no** |
| 221 | DELETE | `/api/production-units/:id` | token | admin, manager | (handler not found) | (inline) | **no** |
| 222 | GET | `/api/reports/kpis` | token | admin, manager | query.from, query.to | kpis | yes |
| 223 | GET | `/api/reports/sales` | token | admin, manager | — | sales | yes |
| 224 | GET | `/api/reports/top-items` | token | admin, manager | query.limit | topItems | yes |
| 225 | GET | `/api/reports/payment-breakdown` | token | admin, manager | — | paymentBreakdown | yes |
| 226 | GET | `/api/reports/hourly` | token | admin, manager | query.date | hourly | yes |
| 227 | GET | `/api/reports/order-types` | token | admin, manager | — | orderTypes | yes |
| 228 | GET | `/api/reports/reconciliation` | token | admin, manager | — | reconciliation | yes |
| 229 | GET | `/api/reports/by-branch` | token | admin, manager | — | byBranch | yes |
| 230 | GET | `/api/reports/menu-engineering` | token | admin, manager | — | menuEngineering | yes |
| 231 | GET | `/api/reports/sla` | token | admin, manager | — | sla | yes |
| 232 | GET | `/api/reports/kitchen-performance` | token | admin, manager | query.prep_target_min, query.station | kitchenPerformance | yes |
| 233 | GET | `/api/reports/cancellations` | token | admin, manager | — | cancellations | yes |
| 234 | GET | `/api/reports/recalls` | token | admin, manager | — | recalls | yes |
| 235 | GET | `/api/reports/ledger` | token | admin, manager | query.limit, query.offset | ledger | yes |
| 236 | GET | `/api/reports/daily-pl` | token | admin, manager | — | dailyPl | yes |
| 237 | GET | `/api/reports/branches` | token | admin, manager | query.branch_id | branchesConsolidated | yes |
| 238 | GET | `/api/reports/stock-variance` | token | admin, manager | query.branch_id, query.from, query.to | stockVariance | yes |
| 239 | GET | `/api/reports/daily-expenses` | token | admin, manager | query.date | listDailyExpenses | yes |
| 240 | POST | `/api/reports/daily-expenses` | token | admin, manager | — | createDailyExpense | yes |
| 241 | DELETE | `/api/reports/daily-expenses/:id` | token | admin, manager | params.id | deleteDailyExpense | yes |
| 242 | GET | `/api/reports/export` | token | admin, manager | query.format, query.report | exportReport | yes |
| 243 | GET | `/api/reservations` | token | admin, manager, cashier, waiter | query.date, query.status | listReservations | yes |
| 244 | POST | `/api/reservations` | token | admin, manager, cashier, waiter | — | createReservation | yes |
| 245 | PATCH | `/api/reservations/:id` | token | admin, manager, cashier, waiter | params.id | updateReservation | yes |
| 246 | POST | `/api/reservations/:id/seat` | token | admin, manager, cashier, waiter | params.id | seatReservation | yes |
| 247 | DELETE | `/api/reservations/:id` | token | admin, manager, cashier, waiter | params.id | deleteReservation | yes |
| 248 | GET | `/api/service-requests` | token | admin, manager, cashier, waiter | query.date, query.status | listReservations | yes |
| 249 | POST | `/api/service-requests` | token | admin, manager, cashier, waiter | — | createReservation | yes |
| 250 | PATCH | `/api/service-requests/:id` | token | admin, manager, cashier, waiter | params.id | updateReservation | yes |
| 251 | POST | `/api/service-requests/:id/seat` | token | admin, manager, cashier, waiter | params.id | seatReservation | yes |
| 252 | DELETE | `/api/service-requests/:id` | token | admin, manager, cashier, waiter | params.id | deleteReservation | yes |
| 253 | GET | `/api/settings/smtp` | token | admin | (handler not found) | (inline) | **no** |
| 254 | PATCH | `/api/settings/smtp` | token | admin | (handler not found) | (inline) | **no** |
| 255 | GET | `/api/settings/alerts` | token | admin, manager | (handler not found) | (inline) | **no** |
| 256 | PATCH | `/api/settings/alerts` | token | admin, manager | (handler not found) | (inline) | **no** |
| 257 | POST | `/api/settings/alerts/run` | token | admin, manager | (handler not found) | (inline) | **no** |
| 258 | POST | `/api/settings/alerts/test` | token | admin, manager | (handler not found) | (inline) | **no** |
| 259 | GET | `/api/settings/currency` | token | admin, manager | (handler not found) | (inline) | **no** |
| 260 | PATCH | `/api/settings/currency` | token | admin, manager | (handler not found) | (inline) | **no** |
| 261 | GET | `/api/shifts/current` | token | admin, manager, cashier | — | currentShift | yes |
| 262 | POST | `/api/shifts/open` | token | admin, manager, cashier | — | openShift | yes |
| 263 | POST | `/api/shifts/:id/close` | token | admin, manager, cashier | — | closeShift | yes |
| 264 | POST | `/api/shifts/:id/cash-movements` | token | admin, manager, cashier | — | createCashMovement | yes |
| 265 | GET | `/api/shifts/:id/cash-movements` | token | admin, manager, cashier | — | listCashMovements | yes |
| 266 | GET | `/api/shifts` | token | admin, manager, cashier | — | listShifts | yes |
| 267 | GET | `/api/shifts/:id/orders` | token | admin, manager, cashier | — | shiftOrders | **no** |
| 268 | GET | `/api/shifts/report/differences` | token | admin, manager, cashier | — | differenceReport | yes |
| 269 | GET | `/api/sync/catalog` | token | any signed-in | — | syncCatalog | yes |
| 270 | POST | `/api/sync/orders` | token | admin, manager, cashier | — | syncOrders | yes |
| 271 | GET | `/api/staff/payroll` | token | manager, admin | — | getPayroll | yes |
| 272 | GET | `/api/staff/schedules` | token | any signed-in | — | listSchedules | yes |
| 273 | POST | `/api/staff/schedules` | token | manager, admin | — | createSchedule | yes |
| 274 | DELETE | `/api/staff/schedules/:id` | token | manager, admin | — | deleteSchedule | yes |
| 275 | POST | `/api/staff/:id/check-in` | token | any signed-in | — | checkIn | yes |
| 276 | POST | `/api/staff/:id/check-out` | token | any signed-in | — | checkOut | yes |
| 277 | GET | `/api/staff/:id/attendance` | token | manager, admin | — | getAttendance | yes |
| 278 | GET | `/api/staff` | token | manager, admin | — | listStaff | yes |
| 279 | POST | `/api/staff` | token | manager, admin | — | createStaff | yes |
| 280 | PATCH | `/api/staff/:id` | token | manager, admin | — | updateStaff | yes |
| 281 | DELETE | `/api/staff/:id` | token | manager, admin | — | deleteStaff | yes |
| 282 | GET | `/api/tables` | token | admin, manager, cashier, waiter | — | listTables | yes |
| 283 | GET | `/api/tables/:id/qr` | token | admin, manager | params.id, query.origin | getTableQr | yes |
| 284 | PATCH | `/api/tables/:id` | token | admin, manager, cashier, waiter | — | updateTable | yes |

# Tenant route audit (generated)

Run `npm run audit:routes` in `backend/` to rebuild. Surfaces that are
not HTTP routes are in `docs/tenant-surfaces.md`.

Across 37 mounted routers: **325 handlers**.

Auth types: `token` = restaurant staff JWT, `platform_operator` = platform
operator token, `platform_setup` = short-lived MFA setup token,
`metrics_secret` = metrics secret header or platform operator, `public` =
no auth middleware.

| Fact | Count |
|---|---|
| Routes without authentication | 11 |
| Routes that read an id from params, query or body | 96 |
| Handlers with no mention of `restaurant_id`/`restaurantId` | 18 |

A handler with no mention of the tenant id is not automatically wrong: it may
call a helper that scopes, or work only on the signed-in user.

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
| POST | `/api/tenants/signup` | selfServeSignup | none |
| POST | `/api/tenants/verify-email` | verifyEmailToken | body.token, query.token |
| POST | `/api/tenants/resend-verification` | resendVerificationEmail | body.phone |
| POST | `/api/platform/login` | login | none |

## Handlers with no tenant id

| Method | Path | Auth | Roles | Handler | Input ids |
|---|---|---|---|---|---|
| POST | `/api/auth/refresh` | public | any signed-in | refresh `src/controllers/auth.js:310` | none |
| POST | `/api/auth/logout` | token | any signed-in | logout `src/controllers/auth.js:343` | none |
| GET | `/api/demo/status` | public | any signed-in | publicStatus `src/controllers/demo.js:18` | none |
| GET | `/api/settings/email-schedules` | token | admin, manager | (inline) `src/routes/email-schedules.js:10` | none |
| POST | `/api/settings/email-schedules` | token | admin, manager | (inline) `src/routes/email-schedules.js:11` | none |
| PATCH | `/api/settings/email-schedules/:id` | token | admin, manager | (inline) `src/routes/email-schedules.js:12` | none |
| DELETE | `/api/settings/email-schedules/:id` | token | admin, manager | (inline) `src/routes/email-schedules.js:13` | none |
| POST | `/api/settings/email-schedules/:id/run` | token | admin, manager | (inline) `src/routes/email-schedules.js:14` | none |
| GET | `/api/inventory/materials/import/template` | token | admin, manager | importMaterialsTemplate `src/controllers/inventory.js:3375` | none |
| GET | `/api/recipes/import/template` | token | admin, manager | recipeImportTemplate `src/controllers/recipes.js:1475` | none |
| POST | `/api/invoices/zatca/csr` | token | admin, manager | generateCsrEndpoint `src/controllers/invoices.js:677` | none |
| POST | `/api/invoices/process-retries` | token | admin, manager | (inline) `src/routes/invoices.js:81` | none |
| GET | `/api/staff/payroll/export` | token | manager, admin | (inline) `src/routes/staff.js:27` | none |
| POST | `/api/tenants/verify-email` | public | any signed-in | verifyEmailToken `src/controllers/tenants.js:520` | body.token, query.token |
| POST | `/api/platform/login` | public | any signed-in | login `src/controllers/platform.js:35` | none |
| POST | `/api/platform/mfa/enroll` | platform_setup | any signed-in | enrollMfa `src/controllers/platform.js:169` | none |
| GET | `/api/platform/tenants/:id/subscription` | platform_operator | any signed-in | getTenantSubscription `src/controllers/platform.js:380` | none |
| GET | `/api/internal/metrics` | metrics_secret | any signed-in | (inline) `src/routes/internal.js:28` | query.window |

## Every route

| # | Method | Path | Auth | Roles | Input ids | Handler | Tenant id |
|---|---|---|---|---|---|---|---|
| 1 | GET | `/api/audit` | token | admin, manager | query.format, query.from, query.limit, query.offset, query.to | listAudit `src/controllers/audit.js:40` | yes |
| 2 | POST | `/api/aggregators/:provider/orders` | **public** | any signed-in | params.provider | intakeOrder `src/controllers/aggregators.js:235` | yes |
| 3 | GET | `/api/aggregators` | token | admin, manager | — | listChannels `src/controllers/aggregators.js:45` | yes |
| 4 | POST | `/api/aggregators` | token | admin, manager | — | createChannel `src/controllers/aggregators.js:65` | yes |
| 5 | PATCH | `/api/aggregators/:id` | token | admin, manager | params.id | updateChannel `src/controllers/aggregators.js:110` | yes |
| 6 | GET | `/api/aggregators/:id/map` | token | admin, manager | params.id | listMap `src/controllers/aggregators.js:187` | yes |
| 7 | PUT | `/api/aggregators/:id/map` | token | admin, manager | params.id | mapItem `src/controllers/aggregators.js:148` | yes |
| 8 | GET | `/api/aggregators/orders/log` | token | admin, manager | — | listAggregatorOrders `src/controllers/aggregators.js:211` | yes |
| 9 | GET | `/api/branches` | token | any signed-in | — | listBranches `src/controllers/branches.js:10` | yes |
| 10 | POST | `/api/branches` | token | admin | — | createBranch `src/controllers/branches.js:24` | yes |
| 11 | PATCH | `/api/branches/:id` | token | admin, manager | — | updateBranch `src/controllers/branches.js:36` | yes |
| 12 | GET | `/api/branches/:id/settings` | token | any signed-in | — | getBranchSettings `src/controllers/branches.js:55` | yes |
| 13 | PATCH | `/api/branches/:id/settings` | token | admin, manager | — | updateBranchSettings `src/controllers/branches.js:67` | yes |
| 14 | GET | `/api/budgets` | token | admin, manager | — | listBudgets `src/controllers/budgets.js:7` | yes |
| 15 | POST | `/api/budgets` | token | admin, manager | — | upsertBudget `src/controllers/budgets.js:22` | yes |
| 16 | DELETE | `/api/budgets/:id` | token | admin, manager | — | deleteBudget `src/controllers/budgets.js:57` | yes |
| 17 | GET | `/api/budgets/variance` | token | admin, manager | query.branch_id, query.period | budgetVariance `src/controllers/budgets.js:66` | yes |
| 18 | POST | `/api/auth/login` | **public** | any signed-in | — | login `src/controllers/auth.js:28` | yes |
| 19 | GET | `/api/auth/me` | token | any signed-in | — | me `src/controllers/auth.js:280` | yes |
| 20 | PATCH | `/api/auth/theme` | token | any signed-in | body.theme | updateTheme `src/controllers/auth.js:360` | yes |
| 21 | PATCH | `/api/auth/email` | token | any signed-in | body.email, body.password | updateEmail `src/controllers/auth.js:381` | yes |
| 22 | POST | `/api/auth/verify-email/send` | token | any signed-in | — | sendMyEmailVerification `src/controllers/auth.js:428` | yes |
| 23 | POST | `/api/auth/refresh` | **public** | any signed-in | — | refresh `src/controllers/auth.js:310` | **no** |
| 24 | POST | `/api/auth/logout` | token | any signed-in | — | logout `src/controllers/auth.js:343` | **no** |
| 25 | POST | `/api/auth/mfa/enroll` | token | any signed-in | — | enroll `src/controllers/mfa.js:17` | yes |
| 26 | POST | `/api/auth/mfa/verify` | token | any signed-in | — | verifyEnrollment `src/controllers/mfa.js:36` | yes |
| 27 | POST | `/api/auth/mfa/disable` | token | any signed-in | — | disable `src/controllers/mfa.js:83` | yes |
| 28 | GET | `/api/auth/devices` | token | any signed-in | — | listDevices `src/controllers/mfa.js:142` | yes |
| 29 | DELETE | `/api/auth/devices/:id` | token | any signed-in | — | revokeDevice `src/controllers/mfa.js:152` | yes |
| 30 | GET | `/api/customers` | token | any signed-in | — | listCustomers `src/controllers/customers.js:36` | yes |
| 31 | GET | `/api/customers/insights` | token | admin, manager | — | customerInsightsAggregate `src/controllers/customers.js:358` | yes |
| 32 | GET | `/api/customers/:id` | token | any signed-in | — | getCustomer `src/controllers/customers.js:87` | yes |
| 33 | GET | `/api/customers/:id/orders` | token | any signed-in | — | getCustomerOrders `src/controllers/customers.js:108` | yes |
| 34 | GET | `/api/customers/:id/insights` | token | any signed-in | — | customerInsights `src/controllers/customers.js:329` | yes |
| 35 | POST | `/api/customers/:id/loyalty/redeem` | token | cashier, manager, admin | — | redeemLoyalty `src/controllers/customers.js:250` | yes |
| 36 | POST | `/api/customers` | token | any signed-in | — | createCustomer `src/controllers/customers.js:133` | yes |
| 37 | PATCH | `/api/customers/:id` | token | any signed-in | — | updateCustomer `src/controllers/customers.js:155` | yes |
| 38 | POST | `/api/customers/:id/loyalty` | token | cashier, manager, admin | — | adjustLoyalty `src/controllers/customers.js:197` | yes |
| 39 | GET | `/api/delivery/orders` | token | admin, manager, cashier | — | listDeliveryOrders `src/controllers/delivery.js:12` | yes |
| 40 | GET | `/api/delivery/orders/:id` | token | admin, manager, cashier | — | getDeliveryOrder `src/controllers/delivery.js:43` | yes |
| 41 | GET | `/api/delivery/drivers` | token | cashier, manager, admin | — | listDrivers `src/controllers/delivery.js:64` | yes |
| 42 | GET | `/api/delivery/my-orders` | token | any signed-in | — | myDeliveryOrders `src/controllers/delivery.js:173` | yes |
| 43 | POST | `/api/delivery/:id/assign` | token | cashier, manager, admin | — | assignDriver `src/controllers/delivery.js:86` | yes |
| 44 | PATCH | `/api/delivery/:id/status` | token | admin, manager, cashier, driver | — | updateDeliveryStatus `src/controllers/delivery.js:123` | yes |
| 45 | GET | `/api/feature-flags` | token | any signed-in | — | list `src/controllers/feature-flags.js:5` | yes |
| 46 | GET | `/api/feature-flags/:key` | token | any signed-in | params.key | get `src/controllers/feature-flags.js:10` | yes |
| 47 | PUT | `/api/feature-flags/:key` | token | any signed-in | params.key | put `src/controllers/feature-flags.js:15` | yes |
| 48 | GET | `/api/demo/status` | **public** | any signed-in | — | publicStatus `src/controllers/demo.js:18` | **no** |
| 49 | POST | `/api/demo/wipe` | token | admin | — | wipe `src/controllers/demo.js:22` | yes |
| 50 | GET | `/api/dashboard/overview` | token | admin, manager | — | overview `src/controllers/dashboard.js:10` | yes |
| 51 | GET | `/api/dashboard/recent-orders` | token | admin, manager | — | recentOrders `src/controllers/dashboard.js:70` | yes |
| 52 | POST | `/api/discounts` | token | admin, manager, cashier | — | createDiscount `src/controllers/discounts.js:54` | yes |
| 53 | GET | `/api/discounts` | token | admin, manager, cashier, waiter | — | listDiscounts `src/controllers/discounts.js:109` | yes |
| 54 | GET | `/api/discounts/validate` | token | admin, manager, cashier | — | validateDiscountCode `src/controllers/discounts.js:140` | yes |
| 55 | POST | `/api/orders/:id/discounts` | token | admin, manager, cashier | — | applyDiscount `src/controllers/discounts.js:177` | yes |
| 56 | DELETE | `/api/orders/:id/discounts/:rowId` | token | admin, manager, cashier | — | removeDiscount `src/controllers/discounts.js:425` | yes |
| 57 | PATCH | `/api/discounts/:id` | token | admin, manager | — | updateDiscount `src/controllers/discounts.js:505` | yes |
| 58 | DELETE | `/api/discounts/:id` | token | admin, manager | — | deleteDiscount `src/controllers/discounts.js:598` | yes |
| 59 | POST | `/api/promotions/preview` | token | admin, manager, cashier, waiter | — | previewPromotions `src/controllers/discounts.js:712` | yes |
| 60 | POST | `/api/orders/:id/promotions/auto-apply` | token | admin, manager, cashier | params.id | autoApplyPromotions `src/controllers/discounts.js:806` | yes |
| 61 | GET | `/api/settings/email-schedules` | token | admin, manager | — | (inline) `src/routes/email-schedules.js:10` | **no** |
| 62 | POST | `/api/settings/email-schedules` | token | admin, manager | — | (inline) `src/routes/email-schedules.js:11` | **no** |
| 63 | PATCH | `/api/settings/email-schedules/:id` | token | admin, manager | — | (inline) `src/routes/email-schedules.js:12` | **no** |
| 64 | DELETE | `/api/settings/email-schedules/:id` | token | admin, manager | — | (inline) `src/routes/email-schedules.js:13` | **no** |
| 65 | POST | `/api/settings/email-schedules/:id/run` | token | admin, manager | — | (inline) `src/routes/email-schedules.js:14` | **no** |
| 66 | GET | `/api/inventory/suppliers` | token | admin, manager | — | listSuppliers `src/controllers/suppliers.js:24` | yes |
| 67 | POST | `/api/inventory/suppliers` | token | admin, manager | — | createSupplier `src/controllers/suppliers.js:62` | yes |
| 68 | PATCH | `/api/inventory/suppliers/:id` | token | admin, manager | params.id | updateSupplier `src/controllers/suppliers.js:90` | yes |
| 69 | GET | `/api/inventory/supplier-prices` | token | admin, manager | query.limit | listSupplierPrices `src/controllers/suppliers.js:138` | yes |
| 70 | GET | `/api/inventory` | token | admin, manager | query.alert, query.branch, query.branch_id, query.category_id, query.limit, query.material_type, query.offset, query.order, query.q, query.search, query.sort, query.status | listInventory `src/controllers/inventory.js:415` | yes |
| 71 | POST | `/api/inventory` | token | admin, manager | — | createInventoryItem `src/controllers/inventory.js:1517` | yes |
| 72 | GET | `/api/inventory/stock` | token | admin, manager | query.branch, query.branch_id, query.item_id | listStock `src/controllers/inventory.js:597` | yes |
| 73 | PATCH | `/api/inventory/stock` | token | admin, manager | — | updateStockSettings `src/controllers/inventory.js:639` | yes |
| 74 | PUT | `/api/inventory/stock` | token | admin, manager | — | updateStockSettings `src/controllers/inventory.js:639` | yes |
| 75 | GET | `/api/inventory${base}/:id` | token | admin, manager | — | getInventoryTransfer `src/controllers/inventory.js:1730` | yes |
| 76 | POST | `/api/inventory${base}/:id/receive` | token | admin, manager | — | receiveInventoryTransfer `src/controllers/inventory.js:1888` | yes |
| 77 | POST | `/api/inventory${base}/:id/complete` | token | admin, manager | — | receiveInventoryTransfer `src/controllers/inventory.js:1888` | yes |
| 78 | POST | `/api/inventory${base}/:id/cancel` | token | admin, manager | — | cancelInventoryTransfer `src/controllers/inventory.js:1966` | yes |
| 79 | DELETE | `/api/inventory${base}/:id` | token | admin, manager | — | cancelInventoryTransfer `src/controllers/inventory.js:1966` | yes |
| 80 | GET | `/api/inventory/counts` | token | admin, manager | query.branch, query.branch_id, query.status | listInventoryCounts `src/controllers/inventory.js:2023` | yes |
| 81 | POST | `/api/inventory/counts` | token | admin, manager | — | createInventoryCount `src/controllers/inventory.js:2062` | yes |
| 82 | GET | `/api/inventory/counts/:id` | token | admin, manager | — | getInventoryCount `src/controllers/inventory.js:2134` | yes |
| 83 | PATCH | `/api/inventory/counts/:id` | token | admin, manager | — | updateInventoryCount `src/controllers/inventory.js:2147` | yes |
| 84 | POST | `/api/inventory/counts/:id/post` | token | admin, manager | — | postInventoryCount `src/controllers/inventory.js:2232` | yes |
| 85 | POST | `/api/inventory/counts/:id/cancel` | token | admin, manager | — | cancelInventoryCount `src/controllers/inventory.js:2303` | yes |
| 86 | GET | `/api/inventory/alerts` | token | admin, manager | query.branch, query.branch_id | listLowStockAlerts `src/controllers/inventory.js:681` | yes |
| 87 | GET | `/api/inventory/transactions` | token | admin, manager | params.item_id, query.from, query.limit, query.offset, query.to | listInventoryTransactions `src/controllers/inventory.js:713` | yes |
| 88 | POST | `/api/inventory/transactions` | token | admin, manager | — | recordInventoryTransaction `src/controllers/inventory.js:800` | yes |
| 89 | GET | `/api/inventory/usage` | token | admin, manager | — | listInventoryUsage `src/controllers/inventory.js:964` | yes |
| 90 | POST | `/api/inventory/usage` | token | admin, manager | body.group_type | createInventoryUsage `src/controllers/inventory.js:1014` | yes |
| 91 | DELETE | `/api/inventory/usage/:id` | token | admin, manager | — | deleteInventoryUsage `src/controllers/inventory.js:1138` | yes |
| 92 | GET | `/api/inventory/expiring` | token | admin, manager | query.branch, query.branch_id, query.days | listExpiringItems `src/controllers/inventory.js:1158` | yes |
| 93 | GET | `/api/inventory/lots` | token | admin, manager | query.branch, query.branch_id, query.include_empty | listLots `src/controllers/inventory.js:2891` | yes |
| 94 | POST | `/api/inventory/expire` | token | admin, manager | — | expireLots `src/controllers/inventory.js:2931` | yes |
| 95 | GET | `/api/inventory/reorder` | token | admin, manager | query.branch, query.branch_id | listReorderItems `src/controllers/inventory.js:1195` | yes |
| 96 | POST | `/api/inventory/reorder/run` | token | admin, manager | — | runReorderCheck `src/controllers/inventory.js:2648` | yes |
| 97 | GET | `/api/inventory/forecast` | token | admin, manager | query.branch, query.branch_id, query.days | inventoryForecast `src/controllers/inventory.js:2660` | yes |
| 98 | GET | `/api/inventory/suggestions` | token | admin, manager | — | inventorySuggestions `src/controllers/inventory.js:2820` | yes |
| 99 | POST | `/api/inventory/suggestions/order` | token | admin, manager | — | createSuggestionsOrder `src/controllers/inventory.js:2837` | yes |
| 100 | GET | `/api/inventory/purchase-orders` | token | admin, manager | query.branch, query.branch_id | listPurchaseOrders `src/controllers/inventory.js:1227` | yes |
| 101 | POST | `/api/inventory/purchase-orders` | token | admin, manager | — | createPurchaseOrder `src/controllers/inventory.js:1259` | yes |
| 102 | GET | `/api/inventory/purchase-orders/:id` | token | admin, manager | — | getPurchaseOrder `src/controllers/inventory.js:1347` | yes |
| 103 | POST | `/api/inventory/purchase-orders/:id/receive` | token | admin, manager | — | receivePurchaseOrder `src/controllers/inventory.js:1369` | yes |
| 104 | GET | `/api/inventory/supplier-performance` | token | admin, manager | — | supplierPerformance `src/controllers/inventory.js:2529` | yes |
| 105 | GET | `/api/inventory/materials` | token | admin, manager | query.alert, query.branch, query.branch_id, query.category_id, query.limit, query.material_type, query.offset, query.order, query.q, query.search, query.sort, query.status | listInventory `src/controllers/inventory.js:415` | yes |
| 106 | POST | `/api/inventory/materials` | token | admin, manager | — | createInventoryItem `src/controllers/inventory.js:1517` | yes |
| 107 | GET | `/api/inventory/materials/import/template` | token | admin, manager | — | importMaterialsTemplate `src/controllers/inventory.js:3375` | **no** |
| 108 | POST | `/api/inventory/materials/import` | token | admin, manager | — | importMaterials `src/controllers/inventory.js:3269` | yes |
| 109 | GET | `/api/inventory/materials/kpi` | token | admin, manager | — | materialsKpi `src/controllers/inventory.js:2958` | yes |
| 110 | GET | `/api/inventory/materials/:item_id/movements` | token | admin, manager | params.item_id, query.from, query.limit, query.offset, query.to | listInventoryTransactions `src/controllers/inventory.js:713` | yes |
| 111 | PATCH | `/api/inventory/materials/:id` | token | admin, manager | params.id | updateInventoryItem `src/controllers/inventory.js:2329` | yes |
| 112 | DELETE | `/api/inventory/materials/:id` | token | admin, manager | params.id | deleteInventoryItem `src/controllers/inventory.js:3113` | yes |
| 113 | DELETE | `/api/inventory/:id` | token | admin, manager | params.id | deleteInventoryItem `src/controllers/inventory.js:3113` | yes |
| 114 | GET | `/api/inventory/waste/report` | token | admin, manager | query.branch_id, query.from, query.to | wasteReport `src/controllers/inventory.js:3074` | yes |
| 115 | GET | `/api/inventory/categories` | token | admin, manager | — | listInventoryCategories `src/controllers/inventory.js:2989` | yes |
| 116 | POST | `/api/inventory/categories` | token | admin, manager | — | createInventoryCategory `src/controllers/inventory.js:3005` | yes |
| 117 | DELETE | `/api/inventory/categories/:id` | token | admin, manager | params.id | deleteInventoryCategory `src/controllers/inventory.js:3031` | yes |
| 118 | PATCH | `/api/inventory/:id` | token | admin, manager | params.id | updateInventoryItem `src/controllers/inventory.js:2329` | yes |
| 119 | POST | `/api/integrations/keys` | token | any signed-in | — | createApiKey `src/controllers/integrations.js:22` | yes |
| 120 | GET | `/api/integrations/keys` | token | any signed-in | — | listApiKeys `src/controllers/integrations.js:99` | yes |
| 121 | POST | `/api/integrations/keys/:id/revoke` | token | any signed-in | — | revokeApiKey `src/controllers/integrations.js:113` | yes |
| 122 | DELETE | `/api/integrations/keys/:id` | token | any signed-in | — | revokeApiKey `src/controllers/integrations.js:113` | yes |
| 123 | POST | `/api/integrations/keys/:id/rotate` | token | any signed-in | — | rotateApiKey `src/controllers/integrations.js:168` | yes |
| 124 | GET | `/api/cancel-reasons` | token | admin, manager, cashier, waiter, chef | query.include_inactive, query.usage | listReasons `src/controllers/cancel-reasons.js:48` | yes |
| 125 | POST | `/api/cancel-reasons` | token | admin, manager | — | createReason `src/controllers/cancel-reasons.js:68` | yes |
| 126 | PATCH | `/api/cancel-reasons/:id` | token | admin, manager | — | updateReason `src/controllers/cancel-reasons.js:117` | yes |
| 127 | GET | `/api/checklists` | token | admin, manager, cashier, waiter, chef | — | listChecklists `src/controllers/checklists.js:63` | yes |
| 128 | POST | `/api/checklists/:id/items` | token | admin, manager | — | createItem `src/controllers/checklists.js:89` | yes |
| 129 | PATCH | `/api/checklists/items/:itemId` | token | admin, manager | — | updateItem `src/controllers/checklists.js:126` | yes |
| 130 | DELETE | `/api/checklists/items/:itemId` | token | admin, manager | — | deactivateItem `src/controllers/checklists.js:162` | yes |
| 131 | GET | `/api/checklists/shift/:shiftId` | token | admin, manager, cashier, waiter, chef | — | shiftChecklists `src/controllers/checklists.js:265` | yes |
| 132 | PATCH | `/api/checklists/runs/:runId/items/:itemId` | token | admin, manager, cashier, waiter, chef | — | checkRunItem `src/controllers/checklists.js:303` | yes |
| 133 | POST | `/api/checklists/runs/:runId/complete` | token | admin, manager, cashier, waiter, chef | — | completeRun `src/controllers/checklists.js:331` | yes |
| 134 | GET | `/api/recipes` | token | admin, manager | query.alert, query.category_id, query.ingredient_id, query.kind, query.q, query.search, query.sort, query.status, query.type | listRecipes `src/controllers/recipes.js:298` | yes |
| 135 | POST | `/api/recipes` | token | admin, manager | — | createRecipe `src/controllers/recipes.js:698` | yes |
| 136 | GET | `/api/recipes/targets` | token | admin, manager | — | getRecipeTargets `src/controllers/recipes.js:896` | yes |
| 137 | PATCH | `/api/recipes/targets` | token | admin, manager | — | updateRecipeTargets `src/controllers/recipes.js:905` | yes |
| 138 | GET | `/api/recipes/categories` | token | admin, manager | — | listRecipeCategories `src/controllers/recipes.js:933` | yes |
| 139 | POST | `/api/recipes/categories` | token | admin, manager | — | createRecipeCategory `src/controllers/recipes.js:951` | yes |
| 140 | PATCH | `/api/recipes/categories/:id` | token | admin, manager | params.id | updateRecipeCategory `src/controllers/recipes.js:974` | yes |
| 141 | DELETE | `/api/recipes/categories/:id` | token | admin, manager | params.id | deleteRecipeCategory `src/controllers/recipes.js:1023` | yes |
| 142 | GET | `/api/recipes/options` | token | admin, manager | — | getRecipeOptions `src/controllers/recipes.js:1048` | yes |
| 143 | GET | `/api/recipes/sales-mix` | token | admin, manager | — | getSalesMix `src/controllers/recipes.js:1135` | yes |
| 144 | GET | `/api/recipes/purchase-plan` | token | admin, manager | — | getPurchasePlan `src/controllers/recipes.js:1204` | yes |
| 145 | GET | `/api/recipes/waste-report` | token | admin, manager | — | getWasteReport `src/controllers/recipes.js:1263` | yes |
| 146 | GET | `/api/recipes/import/template` | token | admin, manager | — | recipeImportTemplate `src/controllers/recipes.js:1475` | **no** |
| 147 | POST | `/api/recipes/import/preview` | token | admin, manager | — | previewRecipeImport `src/controllers/recipes.js:1617` | yes |
| 148 | POST | `/api/recipes/import/commit` | token | admin, manager | — | commitRecipeImport `src/controllers/recipes.js:1629` | yes |
| 149 | GET | `/api/recipes/:id/history` | token | admin, manager | params.id, query.limit | getRecipeHistory `src/controllers/recipes.js:1325` | yes |
| 150 | POST | `/api/recipes/:id/apply-price` | token | admin, manager | params.id | applySuggestedPrice `src/controllers/recipes.js:1359` | yes |
| 151 | GET | `/api/recipes/:id` | token | admin, manager | params.id | getRecipe `src/controllers/recipes.js:362` | yes |
| 152 | PATCH | `/api/recipes/:id` | token | admin, manager | params.id | updateRecipe `src/controllers/recipes.js:753` | yes |
| 153 | DELETE | `/api/recipes/:id` | token | admin, manager | params.id | deleteRecipe `src/controllers/recipes.js:853` | yes |
| 154 | GET | `/api/recipes/:id/cost` | token | admin, manager | params.id | getRecipeCost `src/controllers/recipes.js:377` | yes |
| 155 | GET | `/api/recipes/:id/pdf` | token | admin, manager | params.id | exportRecipePdf `src/controllers/recipes.js:1730` | yes |
| 156 | GET | `/api/invoices` | token | admin, manager, cashier | — | listInvoices `src/controllers/invoices.js:416` | yes |
| 157 | GET | `/api/invoices/:id/qr` | token | admin, manager, cashier | — | getQr `src/controllers/invoices.js:378` | yes |
| 158 | GET | `/api/invoices/:id/deliveries` | token | admin, manager, cashier | — | listReceiptDeliveries `src/controllers/invoices.js:396` | yes |
| 159 | POST | `/api/invoices/:id/retry` | token | admin, manager | — | retrySubmission `src/controllers/invoices.js:523` | yes |
| 160 | GET | `/api/invoices/zatca/status` | token | admin, manager | — | zatcaStatus `src/controllers/invoices.js:651` | yes |
| 161 | POST | `/api/invoices/zatca/onboard` | token | admin, manager | — | onboardCsid `src/controllers/invoices.js:566` | yes |
| 162 | POST | `/api/invoices/zatca/onboard/production` | token | admin, manager | — | onboardProductionCsid `src/controllers/invoices.js:613` | yes |
| 163 | POST | `/api/invoices/zatca/csr` | token | admin, manager | — | generateCsrEndpoint `src/controllers/invoices.js:677` | **no** |
| 164 | POST | `/api/invoices/process-retries` | token | admin, manager | — | (inline) `src/routes/invoices.js:81` | **no** |
| 165 | GET | `/api/menu/public` | **public** | any signed-in | query.restaurant, query.restaurant_id, query.table, query.table_id | publicMenu `src/controllers/menu.js:614` | yes |
| 166 | GET | `/api/menu` | token | any signed-in | — | listMenu `src/controllers/menu.js:137` | yes |
| 167 | POST | `/api/menu/categories` | token | manager, admin | — | createCategory `src/controllers/menu.js:208` | yes |
| 168 | PATCH | `/api/menu/categories/:id` | token | manager, admin | — | updateCategory `src/controllers/menu.js:234` | yes |
| 169 | DELETE | `/api/menu/categories/:id` | token | manager, admin | — | deleteCategory `src/controllers/menu.js:308` | yes |
| 170 | POST | `/api/menu/items` | token | manager, admin | — | createMenuItem `src/controllers/menu.js:354` | yes |
| 171 | PATCH | `/api/menu/items/:id` | token | manager, admin | — | updateMenuItem `src/controllers/menu.js:396` | yes |
| 172 | DELETE | `/api/menu/items/:id` | token | manager, admin | — | deleteMenuItem `src/controllers/menu.js:491` | yes |
| 173 | GET | `/api/menu/prep-estimates` | token | admin, manager, cashier, waiter, chef | query.days | prepEstimates `src/controllers/prep-estimate.js:63` | yes |
| 174 | GET | `/api/menu/margin-alerts` | token | manager, admin | query.status | listAlerts `src/controllers/margin.js:130` | yes |
| 175 | POST | `/api/menu/margin-check` | token | manager, admin | — | runCheck `src/controllers/margin.js:121` | yes |
| 176 | PATCH | `/api/menu/margin-alerts/:id/resolve` | token | manager, admin | — | resolveAlert `src/controllers/margin.js:165` | yes |
| 177 | PATCH | `/api/menu/items/:id/availability` | token | admin, manager, cashier, waiter, chef | — | setItemAvailability `src/controllers/menu.js:536` | yes |
| 178 | GET | `/api/menu/items/:id/branch-prices` | token | manager, admin | params.id | listBranchPrices `src/controllers/menu.js:706` | yes |
| 179 | PUT | `/api/menu/items/:id/branch-prices/:branchId` | token | manager, admin | body.price, params.branchId, params.id | setBranchPrice `src/controllers/menu.js:730` | yes |
| 180 | DELETE | `/api/menu/items/:id/branch-prices/:branchId` | token | manager, admin | params.branchId, params.id | deleteBranchPrice `src/controllers/menu.js:769` | yes |
| 181 | GET | `/api/menu/modifier-groups` | token | any signed-in | — | listModifierGroups `src/controllers/modifiers.js:10` | yes |
| 182 | POST | `/api/menu/modifier-groups` | token | admin, manager | — | createModifierGroup `src/controllers/modifiers.js:56` | yes |
| 183 | PATCH | `/api/menu/modifier-groups/:id` | token | admin, manager | — | updateModifierGroup `src/controllers/modifiers.js:86` | yes |
| 184 | DELETE | `/api/menu/modifier-groups/:id` | token | admin, manager | — | deleteModifierGroup `src/controllers/modifiers.js:114` | yes |
| 185 | POST | `/api/menu/modifier-groups/:id/modifiers` | token | admin, manager | — | addModifierOption `src/controllers/modifiers.js:132` | yes |
| 186 | PATCH | `/api/menu/modifiers/:id` | token | admin, manager | — | updateModifierOption `src/controllers/modifiers.js:174` | yes |
| 187 | GET | `/api/menu/items/:id/modifiers` | token | any signed-in | — | getItemModifiers `src/controllers/modifiers.js:200` | yes |
| 188 | GET | `/api/menu/items/:id/modifier-groups` | token | any signed-in | — | getItemModifierGroups `src/controllers/modifiers.js:266` | yes |
| 189 | PUT | `/api/menu/items/:id/modifier-groups` | token | admin, manager | — | setItemModifierGroups `src/controllers/modifiers.js:289` | yes |
| 190 | POST | `/api/menu/items/:id/combo` | token | admin, manager | — | addComboComponent `src/controllers/modifiers.js:219` | yes |
| 191 | GET | `/api/monitoring/overview` | token | admin, manager | — | overview `src/controllers/dashboard.js:10` | yes |
| 192 | GET | `/api/monitoring/errors` | token | admin, manager | query.limit, query.resolved | listErrors `src/controllers/monitoring.js:260` | yes |
| 193 | POST | `/api/monitoring/errors/resolve` | token | admin, manager | — | resolveErrors `src/controllers/monitoring.js:273` | yes |
| 194 | POST | `/api/orders/public` | **public** | any signed-in | — | createPublicOrder `src/controllers/orders.js:1853` | yes |
| 195 | GET | `/api/orders/public/:id` | **public** | any signed-in | params.id | publicOrderStatus `src/controllers/orders.js:2055` | yes |
| 196 | GET | `/api/orders` | token | admin, manager, cashier, waiter, chef | query.limit, query.offset, query.order_type, query.since, query.table_id, query.unit, query.unpaid | listOrders `src/controllers/orders.js:1516` | yes |
| 197 | POST | `/api/orders` | token | admin, manager, cashier, waiter | — | createOrder `src/controllers/orders.js:292` | yes |
| 198 | POST | `/api/orders/:id/items` | token | admin, manager, cashier, waiter | body.items, params.id | addOrderItems `src/controllers/orders.js:1716` | yes |
| 199 | PATCH | `/api/orders/:id/items/status` | token | admin, manager, cashier, waiter, chef | params.id | changeItemsStatus `src/controllers/orders.js:1261` | yes |
| 200 | PATCH | `/api/orders/:id/items/:itemId/status` | token | admin, manager, cashier, waiter, chef | params.id, params.itemId | changeItemStatus `src/controllers/orders.js:1185` | yes |
| 201 | POST | `/api/orders/:id/items/:itemId/cancel` | token | admin, manager, cashier, waiter, chef | body.source, params.id, params.itemId | cancelOrderItem `src/controllers/orders.js:1347` | yes |
| 202 | PATCH | `/api/orders/:id/status` | token | admin, manager, cashier, waiter, chef | body.disposition, body.expected_version, body.version | changeOrderStatus `src/controllers/orders.js:498` | yes |
| 203 | GET | `/api/orders/:id/status-history` | token | admin, manager, cashier, waiter, chef | — | getOrderStatusHistory `src/controllers/orders.js:1489` | yes |
| 204 | GET | `/api/orders/:id/invoice` | token | admin, manager, cashier | — | getInvoice `src/controllers/invoices.js:364` | yes |
| 205 | POST | `/api/orders/:id/invoice/issue` | token | admin, manager, cashier | — | issueInvoice `src/controllers/invoices.js:93` | yes |
| 206 | POST | `/api/orders/:id/invoice/email` | token | admin, manager, cashier | params.id | emailOrderInvoice `src/controllers/orders.js:2086` | yes |
| 207 | POST | `/api/orders/:id/credit-note` | token | admin, manager | params.id | createCreditNote `src/controllers/invoices.js:696` | yes |
| 208 | POST | `/api/orders/:id/loyalty/redeem` | token | cashier, manager, admin | body.customer_id, params.id | (inline) `src/routes/orders.js:173` | yes |
| 209 | POST | `/api/orders/:id/lock` | token | admin, manager, cashier, waiter, chef | params.id | lockOrder `src/controllers/orders.js:2157` | yes |
| 210 | DELETE | `/api/orders/:id/lock` | token | admin, manager, cashier, waiter, chef | params.id | unlockOrder `src/controllers/orders.js:2210` | yes |
| 211 | POST | `/api/orders/:id/payments` | token | admin, manager, cashier | — | addPayment `src/controllers/payments.js:14` | yes |
| 212 | GET | `/api/orders/:id/payments` | token | admin, manager, cashier | — | getPayments `src/controllers/payments.js:294` | yes |
| 213 | POST | `/api/orders/:id/refund` | token | admin, manager, cashier | — | createRefund `src/controllers/payments.js:319` | yes |
| 214 | GET | `/api/refunds` | token | admin, manager, cashier | — | listRefunds `src/controllers/payments.js:478` | yes |
| 215 | PATCH | `/api/refunds/:id/approve` | token | admin, manager | — | approveRefund `src/controllers/payments.js:507` | yes |
| 216 | POST | `/api/orders/:id/splits` | token | admin, manager, cashier | — | createSplit `src/controllers/splits.js:12` | yes |
| 217 | GET | `/api/orders/:id/splits` | token | admin, manager, cashier, waiter | — | listSplits `src/controllers/splits.js:142` | yes |
| 218 | POST | `/api/orders/:id/splits/:splitId/pay` | token | admin, manager, cashier | — | paySplit `src/controllers/splits.js:166` | yes |
| 219 | DELETE | `/api/orders/:id/splits/:splitId` | token | admin, manager, cashier | — | cancelSplit `src/controllers/splits.js:273` | yes |
| 220 | POST | `/api/print/jobs` | token | any signed-in | — | createPrintJob `src/controllers/print.js:19` | yes |
| 221 | GET | `/api/print/health` | token | admin, manager, cashier, chef | — | printHealth `src/controllers/monitoring.js:17` | yes |
| 222 | GET | `/api/print/recovery` | token | admin, manager, cashier, chef | query.stale_minutes | listPrintRecovery `src/controllers/print.js:243` | yes |
| 223 | POST | `/api/print/recovery` | token | admin, manager, cashier | — | recoverPrintJobs `src/controllers/print.js:273` | yes |
| 224 | GET | `/api/print/jobs` | token | admin, manager, cashier, chef | — | listPrintJobs `src/controllers/print.js:98` | yes |
| 225 | GET | `/api/print/jobs/:id` | token | admin, manager, cashier, chef | — | getPrintJob `src/controllers/print.js:138` | yes |
| 226 | PATCH | `/api/print/jobs/:id` | token | admin, manager, cashier | — | updatePrintJob `src/controllers/print.js:150` | yes |
| 227 | POST | `/api/print/jobs/:id/retry` | token | admin, manager, cashier | — | retryPrintJob `src/controllers/print.js:320` | yes |
| 228 | GET | `/api/production-units/settings` | token | admin, manager, cashier, waiter, chef | — | getSettings `src/controllers/production-units.js:337` | yes |
| 229 | PATCH | `/api/production-units/settings` | token | admin, manager | — | updateSettings `src/controllers/production-units.js:347` | yes |
| 230 | GET | `/api/production-units/resolve` | token | admin, manager | query.branch_id, query.menu_item_id | resolveUnit `src/controllers/production-units.js:307` | yes |
| 231 | GET | `/api/production-units` | token | admin, manager, cashier, waiter, chef | query.branch_id, query.include_inactive | listUnits `src/controllers/production-units.js:58` | yes |
| 232 | POST | `/api/production-units` | token | admin, manager | — | createUnit `src/controllers/production-units.js:94` | yes |
| 233 | PATCH | `/api/production-units/:id` | token | admin, manager | params.id | updateUnit `src/controllers/production-units.js:149` | yes |
| 234 | DELETE | `/api/production-units/:id` | token | admin, manager | params.id | deleteUnit `src/controllers/production-units.js:249` | yes |
| 235 | GET | `/api/reports/kpis` | token | admin, manager | query.from, query.to | kpis `src/controllers/reports.js:122` | yes |
| 236 | GET | `/api/reports/sales` | token | admin, manager | — | sales `src/controllers/reports.js:198` | yes |
| 237 | GET | `/api/reports/top-items` | token | admin, manager | query.limit | topItems `src/controllers/reports.js:247` | yes |
| 238 | GET | `/api/reports/payment-breakdown` | token | admin, manager | — | paymentBreakdown `src/controllers/reports.js:273` | yes |
| 239 | GET | `/api/reports/hourly` | token | admin, manager | query.date | hourly `src/controllers/reports.js:306` | yes |
| 240 | GET | `/api/reports/order-types` | token | admin, manager | — | orderTypes `src/controllers/reports.js:329` | yes |
| 241 | GET | `/api/reports/reconciliation` | token | admin, manager | — | reconciliation `src/controllers/reports.js:349` | yes |
| 242 | GET | `/api/reports/by-branch` | token | admin, manager | — | byBranch `src/controllers/reports.js:407` | yes |
| 243 | GET | `/api/reports/menu-engineering` | token | admin, manager | — | menuEngineering `src/controllers/reports.js:753` | yes |
| 244 | GET | `/api/reports/sla` | token | admin, manager | — | sla `src/controllers/reports.js:926` | yes |
| 245 | GET | `/api/reports/kitchen-performance` | token | admin, manager | query.prep_target_min, query.station | kitchenPerformance `src/controllers/reports.js:977` | yes |
| 246 | GET | `/api/reports/cancellations` | token | admin, manager | — | cancellations `src/controllers/reports.js:1147` | yes |
| 247 | GET | `/api/reports/recalls` | token | admin, manager | — | recalls `src/controllers/reports.js:1356` | yes |
| 248 | GET | `/api/reports/ledger` | token | admin, manager | query.limit, query.offset | ledger `src/controllers/reports.js:1479` | yes |
| 249 | GET | `/api/reports/daily-pl` | token | admin, manager | — | dailyPl `src/controllers/daily-pl.js:554` | yes |
| 250 | GET | `/api/reports/branches` | token | admin, manager | query.branch_id | branchesConsolidated `src/controllers/daily-pl.js:469` | yes |
| 251 | GET | `/api/reports/stock-variance` | token | admin, manager | query.branch_id, query.from, query.to | stockVariance `src/controllers/stock-variance.js:225` | yes |
| 252 | GET | `/api/reports/daily-expenses` | token | admin, manager | query.date | listDailyExpenses `src/controllers/daily-pl.js:574` | yes |
| 253 | POST | `/api/reports/daily-expenses` | token | admin, manager | — | createDailyExpense `src/controllers/daily-pl.js:602` | yes |
| 254 | DELETE | `/api/reports/daily-expenses/:id` | token | admin, manager | params.id | deleteDailyExpense `src/controllers/daily-pl.js:632` | yes |
| 255 | GET | `/api/reports/export` | token | admin, manager | query.format, query.report | exportReport `src/controllers/reports.js:441` | yes |
| 256 | GET | `/api/reservations` | token | admin, manager, cashier, waiter | query.date, query.status | listReservations `src/controllers/reservations.js:73` | yes |
| 257 | POST | `/api/reservations` | token | admin, manager, cashier, waiter | — | createReservation `src/controllers/reservations.js:113` | yes |
| 258 | PATCH | `/api/reservations/:id` | token | admin, manager, cashier, waiter | params.id | updateReservation `src/controllers/reservations.js:168` | yes |
| 259 | POST | `/api/reservations/:id/seat` | token | admin, manager, cashier, waiter | params.id | seatReservation `src/controllers/reservations.js:197` | yes |
| 260 | DELETE | `/api/reservations/:id` | token | admin, manager, cashier, waiter | params.id | deleteReservation `src/controllers/reservations.js:396` | yes |
| 261 | GET | `/api/reservations/no-show-report` | token | admin, manager, cashier, waiter | query.date, query.from, query.to | noShowReport `src/controllers/reservations.js:339` | yes |
| 262 | GET | `/api/reservations/no-shows/report` | token | admin, manager, cashier, waiter | query.date, query.from, query.to | noShowReport `src/controllers/reservations.js:339` | yes |
| 263 | GET | `/api/reservations/report/no-show` | token | admin, manager, cashier, waiter | query.date, query.from, query.to | noShowReport `src/controllers/reservations.js:339` | yes |
| 264 | GET | `/api/service-requests` | token | admin, manager, cashier, waiter | query.date, query.status | listReservations `src/controllers/reservations.js:73` | yes |
| 265 | POST | `/api/service-requests` | token | admin, manager, cashier, waiter | — | createReservation `src/controllers/reservations.js:113` | yes |
| 266 | PATCH | `/api/service-requests/:id` | token | admin, manager, cashier, waiter | params.id | updateReservation `src/controllers/reservations.js:168` | yes |
| 267 | POST | `/api/service-requests/:id/seat` | token | admin, manager, cashier, waiter | params.id | seatReservation `src/controllers/reservations.js:197` | yes |
| 268 | DELETE | `/api/service-requests/:id` | token | admin, manager, cashier, waiter | params.id | deleteReservation `src/controllers/reservations.js:396` | yes |
| 269 | GET | `/api/service-requests/no-show-report` | token | admin, manager, cashier, waiter | query.date, query.from, query.to | noShowReport `src/controllers/reservations.js:339` | yes |
| 270 | GET | `/api/service-requests/no-shows/report` | token | admin, manager, cashier, waiter | query.date, query.from, query.to | noShowReport `src/controllers/reservations.js:339` | yes |
| 271 | GET | `/api/service-requests/report/no-show` | token | admin, manager, cashier, waiter | query.date, query.from, query.to | noShowReport `src/controllers/reservations.js:339` | yes |
| 272 | GET | `/api/settings/smtp` | token | admin | — | getSmtpSettings `src/controllers/settings.js:11` | yes |
| 273 | PATCH | `/api/settings/smtp` | token | admin | — | updateSmtpSettings `src/controllers/settings.js:35` | yes |
| 274 | GET | `/api/settings/alerts` | token | admin, manager | — | getAlertSettings `src/controllers/settings.js:92` | yes |
| 275 | PATCH | `/api/settings/alerts` | token | admin, manager | — | updateAlertSettings `src/controllers/settings.js:127` | yes |
| 276 | POST | `/api/settings/alerts/run` | token | admin, manager | — | runAlertsNow `src/controllers/settings.js:201` | yes |
| 277 | POST | `/api/settings/alerts/test` | token | admin, manager | — | sendTestAlertEmail `src/controllers/settings.js:211` | yes |
| 278 | GET | `/api/settings/currency` | token | admin, manager | — | getCurrencySettings `src/controllers/settings.js:220` | yes |
| 279 | PATCH | `/api/settings/currency` | token | admin, manager | — | updateCurrencySettings `src/controllers/settings.js:235` | yes |
| 280 | GET | `/api/settings/shifts` | token | admin, manager | — | getShiftSettings `src/controllers/settings.js:278` | yes |
| 281 | PATCH | `/api/settings/shifts` | token | admin, manager | — | updateShiftSettings `src/controllers/settings.js:293` | yes |
| 282 | GET | `/api/settings/subscription` | token | admin, manager | — | getSubscriptionSettings `src/controllers/settings.js:258` | yes |
| 283 | GET | `/api/shifts/current` | token | admin, manager, cashier | — | currentShift `src/controllers/shifts.js:150` | yes |
| 284 | POST | `/api/shifts/open` | token | admin, manager, cashier | — | openShift `src/controllers/shifts.js:179` | yes |
| 285 | GET | `/api/shifts/:id/summary` | token | admin, manager, cashier | — | shiftSummary `src/controllers/shifts.js:84` | yes |
| 286 | POST | `/api/shifts/:id/close` | token | admin, manager, cashier | — | closeShift `src/controllers/shifts.js:266` | yes |
| 287 | POST | `/api/shifts/:id/cash-movements` | token | admin, manager, cashier | — | createCashMovement `src/controllers/shifts.js:567` | yes |
| 288 | GET | `/api/shifts/:id/cash-movements` | token | admin, manager, cashier | — | listCashMovements `src/controllers/shifts.js:687` | yes |
| 289 | GET | `/api/shifts` | token | admin, manager, cashier | — | listShifts `src/controllers/shifts.js:449` | yes |
| 290 | GET | `/api/shifts/:id/orders` | token | admin, manager, cashier | — | shiftOrders `src/controllers/shifts.js:497` | yes |
| 291 | GET | `/api/shifts/report/differences` | token | admin, manager | — | differenceReport `src/controllers/shifts.js:514` | yes |
| 292 | GET | `/api/sync/catalog` | token | any signed-in | — | syncCatalog `src/controllers/sync.js:79` | yes |
| 293 | POST | `/api/sync/orders` | token | admin, manager, cashier | — | syncOrders `src/controllers/sync.js:278` | yes |
| 294 | GET | `/api/staff/payroll` | token | manager, admin | — | getPayroll `src/controllers/staff.js:338` | yes |
| 295 | GET | `/api/staff/payroll/export` | token | manager, admin | — | (inline) `src/routes/staff.js:27` | **no** |
| 296 | GET | `/api/staff/schedule/suggest` | token | manager, admin | query.from, query.to | suggestSchedule `src/controllers/staff.js:376` | yes |
| 297 | GET | `/api/staff/schedules` | token | any signed-in | — | listSchedules `src/controllers/staff.js:187` | yes |
| 298 | POST | `/api/staff/schedules` | token | manager, admin | — | createSchedule `src/controllers/staff.js:208` | yes |
| 299 | DELETE | `/api/staff/schedules/:id` | token | manager, admin | — | deleteSchedule `src/controllers/staff.js:242` | yes |
| 300 | POST | `/api/staff/:id/check-in` | token | any signed-in | — | checkIn `src/controllers/staff.js:259` | yes |
| 301 | POST | `/api/staff/:id/check-out` | token | any signed-in | — | checkOut `src/controllers/staff.js:296` | yes |
| 302 | GET | `/api/staff/:id/attendance` | token | manager, admin | — | getAttendance `src/controllers/staff.js:317` | yes |
| 303 | GET | `/api/staff` | token | manager, admin | — | listStaff `src/controllers/staff.js:47` | yes |
| 304 | POST | `/api/staff` | token | manager, admin | — | createStaff `src/controllers/staff.js:63` | yes |
| 305 | PATCH | `/api/staff/:id` | token | manager, admin | — | updateStaff `src/controllers/staff.js:98` | yes |
| 306 | DELETE | `/api/staff/:id` | token | manager, admin | — | deleteStaff `src/controllers/staff.js:169` | yes |
| 307 | GET | `/api/tables` | token | admin, manager, cashier, waiter | — | listTables `src/controllers/tables.js:15` | yes |
| 308 | GET | `/api/tables/:id/qr` | token | admin, manager | params.id, query.origin | getTableQr `src/controllers/tables.js:95` | yes |
| 309 | PATCH | `/api/tables/:id` | token | admin, manager, cashier, waiter | — | updateTable `src/controllers/tables.js:61` | yes |
| 310 | POST | `/api/tenants/signup` | **public** | any signed-in | — | selfServeSignup `src/controllers/tenants.js:393` | yes |
| 311 | POST | `/api/tenants/verify-email` | **public** | any signed-in | body.token, query.token | verifyEmailToken `src/controllers/tenants.js:520` | **no** |
| 312 | POST | `/api/tenants/resend-verification` | **public** | any signed-in | body.phone | resendVerificationEmail `src/controllers/tenants.js:549` | yes |
| 313 | POST | `/api/tenants` | platform_operator | any signed-in | — | provisionTenant `src/controllers/tenants.js:145` | yes |
| 314 | POST | `/api/tenants/:id/archive` | platform_operator | any signed-in | — | archiveTenant `src/controllers/tenants.js:259` | yes |
| 315 | POST | `/api/tenants/:id/restore` | platform_operator | any signed-in | — | restoreTenant `src/controllers/tenants.js:283` | yes |
| 316 | GET | `/api/tenants/:id/export` | platform_operator | any signed-in | — | exportTenant `src/controllers/tenants.js:309` | yes |
| 317 | POST | `/api/platform/login` | **public** | any signed-in | — | login `src/controllers/platform.js:35` | **no** |
| 318 | POST | `/api/platform/mfa/enroll` | platform_setup | any signed-in | — | enrollMfa `src/controllers/platform.js:169` | **no** |
| 319 | POST | `/api/platform/mfa/verify` | platform_setup | any signed-in | — | verifyMfa `src/controllers/platform.js:189` | yes |
| 320 | POST | `/api/platform/impersonate` | platform_operator | any signed-in | — | impersonate `src/controllers/platform.js:239` | yes |
| 321 | GET | `/api/platform/tenants/:id/quota` | platform_operator | any signed-in | — | getTenantQuota `src/controllers/platform.js:310` | yes |
| 322 | PUT | `/api/platform/tenants/:id/quota` | platform_operator | any signed-in | — | setTenantQuota `src/controllers/platform.js:328` | yes |
| 323 | GET | `/api/platform/tenants/:id/subscription` | platform_operator | any signed-in | — | getTenantSubscription `src/controllers/platform.js:380` | **no** |
| 324 | PUT | `/api/platform/tenants/:id/subscription` | platform_operator | any signed-in | — | setTenantSubscription `src/controllers/platform.js:405` | yes |
| 325 | GET | `/api/internal/metrics` | metrics_secret | any signed-in | query.window | (inline) `src/routes/internal.js:28` | **no** |

# Plan: Raw Materials Management + Recipes & Dish Costing

## Goal
Deliver two connected modules:
1. **Raw materials** (food + packaging): purchase price, unit conversion, stock balance, usage-unit cost, yield, categories, status, alerts, movements, purchase plan.
2. **Recipes & dish costing**: cost per dish/prep from raw materials, sub-recipes, packaging, waste, extra costs; Food Cost %, Total Direct Cost %, margin, suggested selling price from target FC%/TC%.

Reuse existing `inventory_items`, `inventory_usage`, `v_menu_item_cost`, lots, and recipes page.

## Phase 1 — Data model (migrations)
- `inventory_categories` (id, restaurant_id, name, type food/pack, sort_order).
- Extend `inventory_items`:
  - `material_type` (food/packaging) default food.
  - `category_id` FK (nullable).
  - `status` (active/archived/suspended) default active (replace boolean is_active or keep synced).
  - `estimated_monthly_usage` numeric nullable.
  - keep purchase_unit, conversion_factor, yield_pct, unit_cost, sku.
- `recipe` header? Reuse `menu_items` as recipes (type: sold/prep). Add `recipe_type` (sold/prep) and `classification` (main, beverage, appetizer, dessert, add-on, prep, etc.) and `target?` no, targets in settings.
- Settings table/row for target FC% and TC% per restaurant.
- `recipe_cost_snapshot`? Optional view `v_recipe_cost` extending v_menu_item_cost with packaging, extras, waste, sub-recipes, cycle detection.

## Phase 2 — Backend APIs
Raw materials:
- CRUD `/api/inventory/materials` (list with filters: search, type, status, category, alerts; pagination/sort).
- KPI endpoint or aggregate in list response (totals, low stock, zero balance, total value) respecting filters.
- Excel import: upload, preview, commit; download template.
- Movements log `/api/inventory/materials/:id/movements` with branch/date/type filters.
- Purchase plan endpoint (estimated usage from recipes × planned sales).
- Archive/suspend validations (reject if stock or used in recipe).

Recipes:
- CRUD `/api/recipes` (list filters: search, type, status, category, alerts, ingredient).
- Table/card view data from same endpoint.
- Cost breakdown endpoint (food, pack, extras, waste, sub-recipes, FC%, TC%, margin, suggested price).
- Expandable "used in" list.
- Export recipe to PDF.

## Phase 3 — Frontend: Raw materials page
- New/extend inventory tab: filters with counts, KPI cards bound to filters, table with sortable columns, hyperlinks to movements and recipes.
- Add/edit form (modal) with live conversion preview.
- Import wizard (template download, upload, preview, commit).
- Movements drawer/page with filters.

## Phase 4 — Frontend: Recipes page (redesign)
- Toggle table/cards.
- Filters with counts.
- Expandable rows with bar chart (food vs pack) and "used in"/pricing panel.
- Add/edit recipe form with ingredients (raw + sub-recipe), quantities, group, waste %, extras.
- Cost KPIs and suggested price based on targets.
- PDF export.

## Phase 5 — Validations & business rules
- Duplicate name/sku rejection.
- Archive/suspend blocked if stock > 0 or used in active recipe.
- Changing usage unit/conversion blocked if stock > 0 (or convert stock).
- Cycle detection in sub-recipes.
- Yield between 1–100.

## Phase 6 — Reporting & polish
- Waste report, purchase plan report.
- Mobile responsiveness, accessibility.
- Tests: API + frontend.

## Risks
- Large UI scope; split into milestones.
- Data migration for existing inventory_items (material_type default food).
- Performance of recursive cost view; add indexes.

## Out of first pass
- Multi-language new keys (add as needed).
- Advanced forecasting (use simple planned sales).

## Deliverables
- Migrations 65+.
- Backend controllers/routes.
- Frontend pages + JS.
- Tests.
EOF
# Plan: PAR option A + currency (SAR default, changeable later)

Decisions taken:
- PAR option A: PAR = minimum stock level only. Low-stock alert/KPI use `min_quantity` (per-branch) / `reorder_point`. `estimated_monthly_usage` is planning/display data only, never a stock threshold.
- Default currency = SAR (Saudi Riyal). Currency becomes changeable from settings in a later phase.

## Phase 1 — PAR option A (min stock level only)
- Backend: keep low-stock logic as `min_quantity > 0 AND quantity > 0 AND quantity <= min_quantity` (KPI) and `reorder_point > 0 AND quantity <= reorder_point` (reorder drafts). Do not use `estimated_monthly_usage` for any threshold.
- Frontend materials page: low-stock dot and "أقل من الحد" filter use `min_quantity`; "الاستهلاك الشهري" column stays informational.
- Tests: keep `validations-waste` and `inventory-materials` passing; add a case that an item with `estimated_monthly_usage` set but `min_quantity = 0` is not low-stock.
- No DB change.

## Phase 2 — Default currency SAR
- DB already defaults `restaurants.currency = 'SAR'`. Verify seed/demo rows use SAR.
- Backend: read `restaurants.currency` where money is formatted; fall back to `SAR`.
- Frontend: keep i18n default `currency: "SAR"` (en) / `"ريال"` (ar) until Phase 3; ZATCA stays SAR.
- No user-facing change; establishes the data source.

## Phase 3 — Currency changeable from settings (later)
- Backend: add `GET/PATCH /api/settings/currency` (or extend restaurant settings) validating ISO-4217 code; update `restaurants.currency`.
- Frontend: settings page currency selector; load currency into app config; format money with selected code/symbol.
- Replace hardcoded "ريال"/"SAR" strings in i18n templates with the dynamic currency.

## Phase 4 — Vegetable oil L↔g density
- Add density (0.921) conversion for vegetable oil; flag approximate in UI.

## Phase 5 — Excel import (materials)
- Template download, upload, preview, commit.

## Phase 6 — Pack size
- Add pack size field/validation when unit is can/carton.

## Phase 7 — Block usage-unit change when stock exists
- Prevent changing `unit`/`conversion_factor` if stock > 0.

## Phase 8 — Purchase plan UI
- Wire `/api/inventory/suggestions` to a UI panel.

## Phase 9 — Mobile/keyboard/aria polish
- Finish accessibility and responsive tweaks.

## Suggested order
Phase 1 → Phase 2 → Phase 3 → Phase 4 → Phase 5 → Phase 6 → Phase 7 → Phase 8 → Phase 9.

## Notes
- Version bump required before any commit/push (backend/package.json single source).
- Do not change PAR behavior beyond option A.
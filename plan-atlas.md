# Project Atlas — the next ten phases for RManPro

> Name: **Atlas** — it carries the whole restaurant: money, stock, people and orders.
> Status: planned, **not started**. Nothing in this file is built yet.
> Previous plan: `plan-ury.md` (6 of 6 phases done).

## Why this plan

RManPro now runs the day: POS, kitchen, stock, invoices, shifts, P&L, reservations.
The next value is not more screens. It is **seeing where money leaks**, **using the
data we already store**, and **reaching more orders**. Atlas does that in ten phases.

## What already exists (so we do not rebuild it)

- `staff.monthly_salary` — pay per person is stored.
- `shifts` — `opened_at` / `closed_at` give real worked hours.
- `budgets` — `restaurant_id`, `branch_id`, `period` (YYYY-MM), `category`
  (revenue, food_cost, labor, overhead), `amount`.
- `purchase_orders` + `purchase_order_items` — draft/ordered/received, unit cost,
  received quantity, batch and expiry.
- `inventory_lots` — per-batch remaining quantity, unit cost, FIFO.
- `order_items.prep_seconds` — real prep time per line, written on `ready`.
- `table_reservations`, `service_requests` — phase 6.
- `pdfkit` — already used by reports and recipes for PDF output.
- `ops-mail.js` — the mail sender for overdue tickets.

## Stages

| Stage | Phases | Question it answers |
|---|---|---|
| **A — Money** | 1–4 | Where does the profit go? |
| **B — Day** | 5–7 | What needs action right now? |
| **C — Scale** | 8–10 | How do we buy better and sell more? |

## Phases

Each phase ships alone: one migration, one test file, version bump, changelog
entry in `frontend/js/nav.js`, commit and push to `beam`, then a milestone report.

| # | Phase | Scope | New migration | Version |
|---|---|---|---|---|
| 1 ✅ | **Stock variance** | Count sheets already existed (`inventory_counts`), so no new table. For a period: expected use from recipes × sold quantity, actual use from opening + received − closing, gap in quantity and money. Report `stock-variance` with CSV. | none | 0.784.0 |
| 2 ✅ | **P&L over a period** | The P&L takes `from` + `to` or a preset (day, week, month). Monthly `budgets` are prorated to the range. Day-by-day trend table. PDF next to the CSV, through the existing export route. | none (queries only) | 0.785.0 |
| 3 ✅ | **Labour cost** | Worked hours from `shifts` × pay: an optional `staff.hourly_rate`, else `monthly_salary` over `labor_hours_per_month` (setting, default 240). `labor` block in the P&L with hours, cost, % of sales, per-person rows and the budget line. Restaurant-wide, because shifts carry no branch. | `85_labor_cost.sql` | 0.786.0 |
| 4 ✅ | **Margin guardrails** | `menu_items.target_margin_pct`, `margin_alerts` with one open row per item. Real margin from the recipe at the lot price; suggested price to hit the target. Check runs after a menu price change and a purchase receipt, and on demand; screen in `menu-admin`. Mail is left to phase 7, where the alert channels land. | `86_margin_alerts.sql` | 0.787.0 |
| 5 ✅ | **Prep-time estimate** | Average `prep_seconds` per menu item over the last N days (default 30, max 180). `GET /api/menu/prep-estimates` plus `prep_minutes` on the menu list and the public QR menu. Shown on the KDS ticket, the POS order line and the QR page; a dish with no cooked history shows no time. | none | 0.788.0 |
| 6 ✅ | **Reservation to order** | `seated_at` on the booking. `POST /api/reservations/:id/seat` opens an empty dine-in order on the booked table, marks the table busy and stores `order_id`; a second tap returns the same order. The till opens that table (`pos.html?table=<id>`). A sweep marks an unseated booking `no_show` after `reservation_grace_minutes` (default 20). | `87_reservation_seating.sql` | 0.789.0 |
| 7 ✅ | **Manager alerts** | `alert_log` is the cooldown and the history. One sweep covers five triggers: late ticket, table call open too long, cash short at a shift close, low stock and an open margin alert. One email per kind; settings (switches, limits, cooldown) in `restaurants.settings.alerts`; `POST /api/settings/alerts/run` for a manual sweep. Telegram stays for a later phase. | `88_alert_settings.sql` | 0.790.0 |
| 8 ✅ | **Purchase orders and supplier prices** | `suppliers` and `supplier_prices`; `supplier_id` on materials and on purchase orders; old text names are backfilled and linked. Receiving a PO records that supplier's price for the material (same number as the lot and the weighted average). Inventory page gets the supplier book and the price history. | `89_suppliers.sql` | 0.791.0 |
| 9 ✅ | **All branches on one screen** | `GET /api/reports/branches?from&to&branch_id` runs the phase 2 P&L for each active branch and adds its late tables (open bills past the attention limit). The dashboard gets a branch card with the totals line and a branch switch. | none | 0.792.0 |
| 10 ✅ | **Aggregator orders** | One intake endpoint for HungerStation, Jahez and Talabat with a per-channel key (stored only as a hash). Each partner item code maps to a menu item, the order is created as a delivery order through the till path, and an outbox worker sends every status change to the partner webhook with retries. A repeated partner order id returns the same bill. | `90_aggregators.sql` | 0.793.0 |

## Order and reasons

1. Stock variance first: it finds money that is already lost, and the data is ready.
2. Period P&L second: the variance report hangs off it, and the budget rows exist.
3. Labour third: it finishes the cost side of the P&L.
4. Margin guardrails fourth: they need the cost numbers from phases 1–3.
5. Prep estimate fifth: cheap, uses stored data, and helps the kitchen today.
6. Reservation handoff sixth: it closes the loop phase 6 left open.
7. Alerts seventh: they are only useful once there is something worth telling.
8. Suppliers eighth: it makes the cost side exact and cuts typing.
9. Branch view ninth: cheap, and it needs phases 2 and 3.
10. Aggregators last: biggest effort, needs outside partners, highest reach.

## Rules for every phase

- Server-side checks, not only UI checks.
- One Jest test file per phase; `tests/frontend-pages.test.js` and
  `tests/i18n-keys.test.js` must pass.
- Arabic and English keys in `frontend/js/i18n.js`.
- Version bump in `backend/package.json` and a changelog entry in `nav.js`.
- Migrations added at the end of `database/migrate.sh`.
- Commit and push to `beam` at the end of the phase.
- Report the milestone: phase X of 10 done, Y left.

## Not in Atlas

- Kiosk hardware and staff commissions (low return now).
- Full reprint of a kitchen ticket after an edit (rejected in `plan-ury.md`).
- WhatsApp reports (no fixed integration yet; Telegram covers the need in phase 7).

## Milestone

10 of 10 phases done. Stage C is complete. Atlas is complete.

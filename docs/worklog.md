# Worklog

## Long task part B step 11 — KDS layout per mockup (0.986.25)
- `frontend/css/app.css`: KDS block appended — 3 equal columns with centered column titles, white rounded cards with a flush colored header bar, plain item lines, one full-width dark next-step button at the bottom of each card, compact secondary buttons (lock/recall) kept below it.
- `frontend/js/kds.js`: ticket header colors per mockup (dark navy new/preparing, indigo ready, red when overdue); the age reads `kds_late_badge` on an overdue ticket and `kds_age_minutes` otherwise; column titles use new i18n keys; the next-step button is a direct child of the card; item lines show the quantity first.
- `frontend/js/i18n.js`: new keys `kds_col_new`, `kds_col_preparing`, `kds_col_ready`, `kds_late_badge`, `kds_age_minutes` in ar/en/ur.
- Tests: `frontend-syntax`, `frontend-pages`, `i18n-keys`, `i18n-completeness`.

## Long task part B step 10 — POS layout per mockup (0.986.24)
- `frontend/css/app.css`: new POS block appended (wins over the older Phase 2 rules and the page `<style>`): full-width page, menu area + 380px order panel, table title as a large heading (`#selectedTableLabel`), wide search, category pills above the cards (dark active pill), 3-column menu cards (min-height 140px, bold name at the start, accent price at the end), airy white panel look.
- Order panel: `#orderList` scrolls inside a fixed max-height so the summary, the total and both buttons stay on screen without page scroll; buttons stacked full width (outlined Send to kitchen, filled Pay with the total).
- `frontend/pos.html`: `#selectedTableBar` (label + change-table button, IDs kept) moved above the menu section.
- `frontend/js/pos.js`: order lines rebuilt as name + line total + quantity stepper (`+` / count / `−`, minus at one removes the line) and the existing Remove button kept; `#payBtn` label now shows the amount (`pos_pay_total`).
- `frontend/js/i18n.js`: new keys `pos_pay_total`, `pos_qty_inc`, `pos_qty_dec` in ar/en/ur.
- Tests: `frontend-syntax`, `frontend-pages`, `pos-page`, `i18n-keys`, `i18n-completeness`.

## Part A review suggestions applied (0.986.23)
- Login lockout: the failed-attempt count now starts after the last success for the same phone + IP (4 failures + a success + 1 failure no longer locks). A successful login therefore resets the window. New test in `auth-lockout.test.js`.
- Lockout check errors: the empty `catch` now logs `console.warn` with the error message, so a broken check is visible in the server log.
- Offline queue: a legacy pending entry with no restaurant tag can never upload safely, so `sync()` now parks it in the failed list (visible to the cashier, removable, frees the 100 cap) instead of keeping it pending forever. Test updated in `offline-queue.test.js`.
- Restore drill: the orphan check uses an explicit list `NULL_TENANT_TABLES="error_log login_attempts"`; every other tenant table treats a NULL `restaurant_id` as an orphan. Test added in `restore-check-isolation.test.js`.
- Migration `118_login_attempts_phone_ip_idx.sql`: index `login_attempts (phone, ip, created_at DESC)` for the lockout lookup; added to `migrate.sh`. Applied locally (118 migrations).
- Tenant audit allowlist entry updated for the new lockout query hash (`auth.js:c197f2e43503`); reports regenerated; audit green (861 statements, 0 unallowed).
- Tests: `auth-lockout`, `offline-queue`, `restore-check-isolation`, `tenant-audit` — 32 passed. `npm run lint` clean.
- `docs/tenant-route-audit.md` regenerated (`npm run audit:routes`): the handler line numbers in `auth.js` moved by the new lockout query and logging. Full suite after that: 158 suites, 1861 passed, 1 skipped.

## Restore drill: NULL restaurant_id is not an orphan (0.986.22)
- `deployment/restore-check.sh` flagged a failed `login_attempts` row with `restaurant_id = NULL` (a login before the tenant is known) as an orphan and failed CI. The orphan check now requires a non-null `restaurant_id` that points to no restaurant.
- Local restore drill passes: 689 rows across 13 tables, all sums match.

## Offline sale across a restaurant switch (0.986.21)
- `offline-queue.test.js`: a sale tagged restaurant A is not sent or removed while the queue belongs to restaurant B, and uploads once when back on A; an untagged legacy entry stays pending.
- `offline-replay.test.js`: end-to-end with two restaurants: A's offline sale never lands in B, B's own sale lands in B, and A's sale uploads to A when the token returns.

## Money tests: partial, split, replay, VAT with discount (0.986.20)
- `payments.test.js`: replay with an idempotency key keeps one row and 3.00; partial payments 4.00 + 5.99 + 0.01 reach paid (overpayment 0.02 refused); a 3.00 cash + 7.00 card split marks the order paid.
- `tax.test.js`: fixed 10 discount on a 100 item in a fresh fixture: inclusive 90.00 = 78.26 + 11.74, exclusive 90.00 + 13.50 = 103.50, order and invoice lines agree.

## Inventory cancel: retry after return (0.986.19)
- Added a `cancel-multi-ingredient` case: after a `return` cancel, retries with `waste` then `return` write no new ledger rows and leave stock unchanged. Existing tests already cover return, waste, partial return and repeated cancels for a two-material recipe.

## Long task step 5: named failing tests re-run (0.986.18)
- On Node 24.22.1, `reservation-followups` (3), `pl-period` (4, PDF), `recipes-costing` (6, PDF), `recall-report` (7, PDF), `zatca-live` (5), `invoices` (12), `regressions` (14, ZATCA mode/onboarding) and `tax` (20) all pass. No code change.

## Login lockout: scope tests (0.986.17)
- Added `lockout scope` tests: a one-restaurant phone locks after 5 failed attempts from different IPs; a two-restaurant phone locks neither staff row and only locks phone + IP (same IP gets 423, another IP logs in with 200). No production code change needed.

## Login lockout: real X-Forwarded-For test (0.986.16)
- Rewrote the trust-proxy test in `auth-lockout.test.js`: compares `host(ip)` to the real address and simulates one proxy that appends the real client address after a client-written fake entry. Fails if `clientIp` reads the first header entry (verified by a temporary mutant), passes with the current code.

## Tenant audit: allowlist the login lockout count (0.986.15)
- Added allowlist entry `backend/src/controllers/auth.js:6648fd8e7874`: the failed `login_attempts` count runs before the tenant is known and is keyed by phone + IP (same cross-tenant login path as the staff lookup). It returns only a count and reads no tenant data.
- Regenerated `tenant-audit-report.md/json` with the entry. `tenant-audit.js --pass` exits 0 from a restored report.

## Phase 0 — long task baseline (0.986.14)
- Fresh empty database `rman_longtask` (owner restaurant_user), then `migrate.sh --with-seed` (all 117 migrations applied, exit 0). `rman_app` connects and is not a superuser.
- Lint: clean (exit 0).
- Tests (`npm test -- --runInBand`): 157 suites passed, 1 failed, 1 skipped; 1849 tests passed, 1 failed, 1 skipped. The failure is `tests/tenant-audit.test.js`: one new REVIEW/UNSCOPED statement `backend/src/controllers/auth.js:6648fd8e7874` (the login_attempts count query).
- Added `docs/long-task-progress.md` to track the 16 long-task steps.

## KDS: order ordering fix (0.986.4)
- On status change (confirm/ready/served/recall) and WS status messages, re-render the whole board from cachedOrders instead of moving a single card to the end of a status group. Keeps stable server order.

## KDS: sound gain 1 + per-dish totals (0.986.3)
- Raised new-order beep gain to 1.0.
- \"Orders in progress\" panel now aggregates quantity per dish (name x qty), e.g. حمص x 2.

## KDS: sound + in-progress orders (0.986.2)
- Raised new-order beep gain from 0.2 to 0.6 (~3x volume).
- Replaced per-dish \"All day\" totals panel with \"Orders in progress\": chips showing each active (not cancelled, not fully delivered) order number and its open-line count. Station/course filters respected.
- Updated kds_allday label in ar/en/ur.

## UI redesign — sidebar contrast fix (0.986.1)
- Fixed: nav menu words invisible in light mode. Sidebar now overrides CSS variables (--text, --muted, --border, --surface, --accent) so all child text/icons inherit the navy palette instead of the light theme's dark navy.

## UI redesign — palette alignment (0.986.0)
- Applied design palette from attached mockups to light and dark themes: purple accent (#4338ca light / #6c5ce7 dark), cool light background (#f8f9fc), dark navy text (#1a193b).
- Sidebar is now permanently dark navy (#1e1b36) in both themes, with purple active pill (#4931d9); nav links white/muted; logout/theme/lang buttons adapted.
- Dark mode preserved (toggle unchanged); print styles untouched.
- Tests: frontend-syntax + frontend-pages (102) pass; CSS-only change, no JS/HTML edits.

## Phase 0 — Baseline
- Tests: 157 of 158 suites passed, 1 skipped, 19 failed (shared-DB interference), 1775 passed, 70 failed, 1846 total.
- Lint: clean (exit 0).
- Audits: tenant (859 statements, 774 scoped, 69 review, 16 unscoped, 0 unallowed); system-pool OK; rls gate 80/80 OK; routes 324 (11 public, 17 no-tenant).
- Fix: migration 116 trigger skips tombstone when restaurant is being purged.

## Phase 1 — Login lockout
- Done: phone+IP lockout (5/15 min) via login_attempts; single-account account lock; multi-account phones not account-locked; frontend restaurant selector on restaurant_required.
- Gaps: no CAPTCHA, no distributed-IP protection, PIN shares password path.

## Phase 7 — UI (verified, 0.985.0)
- i18n completeness/keys tests: 112 passed (i18n-completeness, i18n-keys, frontend-syntax, frontend-pages).
- No missing translation keys detected by tests.
- Visual review (AR/EN, mobile/desktop) and before/after screenshots not captured: Chromium missing libglib in this environment.
- UI redesign (separate brief) not started: requires ui-redesign branch + screenshots; user requested same beam/no new branch, so deferred.

## Phase 6 — Operations (re-validated, 0.984.0)
- Empty-DB install: ran full migrate.sh --with-seed on fresh local PostgreSQL 19; all 117 migrations applied; exit 0.
- Idempotency: second run reported "database is up to date (nothing to apply)".
- Backup/restore: pg_dump + restore into rman_restore; migrate.sh reported up to date.
- Redis dual-version: not available in this environment (no Redis); recorded only.
- Upgrade from older release: not executed (no older migration set available).

## Hotfix — migrate checksum (0.983.0)
- Cause: phase 0 edited applied migration 116; production DB recorded old checksum, causing migrate.sh to fail and container restart loop.
- Fix: reverted 116 to original checksum; added idempotent migration 117 with the trigger skip; registered in migrate.sh.
- Verified: migrate-list test (all sql files listed), checksum 116 = 9c5d3f…; no DB available here to run migrate twice.

## Phase 7 — UI
- Ran i18n/frontend tests; fixed missing restaurant_label key. No redesign; screenshots not captured (Chromium missing libglib).

## Phase 6 — Operations
- Ran migrate.sh twice: first applied pending (116 ok), second reported up to date. Idempotent.
- Empty-DB install and backup/restore not executed in this environment.

## Phase 5 — Inventory and money tests
- Ran inventory-stock, recipes-costing, orders: 5 suites, 44 tests passed.

## Phase 4 — Tenant isolation proof
- audit:rls: 80 tables, 80 ok. RLS gate passes.
- Note: full test run under non-superuser not executed in this environment.

## Phase 3 — Security review (0.943–0.962)
- Reviewed: tenant leak scan (pass), auth MFA, platform operator, saas signup, subscriptions, offline replay tests pass individually.
- No new code changes in this pass; shared-DB full-run failures are test interference, not product bugs.

## Phase 2 — KDS paid/served hiding
- Done: paid tickets with all open (non-cancelled) lines served are hidden; cancelled lines no longer keep them visible; paid items still preparing remain visible.
## 0.986.5 — Lockout trust proxy + tests + clean-DB run
- Security: `clientIp()` in `backend/src/controllers/auth.js` no longer reads `X-Forwarded-For` directly; relies on Express `trust proxy` resolution (`req.ip`), so a client cannot spoof/rotate its IP to evade the 5/15 lockout. `app.set("trust proxy", 1)` already in `backend/src/app.js`.
- Tests added: `backend/tests/auth-lockout.test.js` (account lockout after 5 failures, X-Forwarded-For not honoured, `restaurant_required` + login with `restaurant_id`); paid-KDS hiding case added to `backend/tests/frontend-pages.test.js`.
- Regenerated `docs/tenant-route-audit.md` after line shifts.
- Clean-DB run (restaurant_test, migrated with --with-seed, app as rman_app non-superuser): 158/159 suites pass, 1849 tests pass, 1 failure (tenant-route-audit doc sync) fixed by regenerating the audit doc. 1 skipped suite.
- UI: CSS/palette + sidebar alignment remains (0.986.0–0.986.1); no HTML layout changes (page-control tests preserved). Full mockup layout matching deferred (Chromium unavailable for screenshots).

## 0.986.13 — Settings hub alignment (0.986.13)
- settings-operations.html: added a settings hub block with 6 rows (المطعم والفروع / المطبخ / الطباعة / الفاتورة الإلكترونية / الإيميل والتنبيهات / الموظفين والورديات) matching the mockup, each a link to its area (zatca.html, smtp-setup.html, shifts.html, or in-page anchors). Added ids to the six operational sections (sec-account, sec-shifts, sec-kitchen, sec-cancel, sec-checklists, sec-agg). Added CSS for `.settings-hub` / `.settings-row` cards (white rounded cards, title right, subtitle left, hover accent). Added 12 i18n keys (settings_hub_*) in ar/en/ur. All control IDs preserved; frontend-pages (103), frontend-syntax (43), i18n (10), settings-operations-page (all) pass.

## 0.986.6–0.986.12 — UI HTML alignment + KDS columns (0.986.6–0.986.12)
- login.html: centered card with shadow/radius (0.986.6). dashboard.html: metric cards grid (0.986.7). orders.html: header/filters flex (0.986.8). menu-admin.html + settings-operations.html: page headers (0.986.9).
- KDS: renderBoard as 3 columns (جديد/بيتحضر/جاهز للتقديم) (0.986.10); order cards with colored header bars + full-width footer buttons (0.986.11).
- KDS: 3 columns now independent flex containers (no grid holes/gaps between columns of different heights) (0.986.12). Verified via jsdom: 3 columns, colored header bars (statusColors bg), full-width footer buttons (flex:1).
- Tests after each change: frontend-pages (103 pass), frontend-syntax (43 pass), i18n (10 pass). Chromium unavailable for screenshots.

## 0.986.26 — Review/simplification of POS and KDS (steps 10–11)
- CSS: removed duplicate Phase 2/3 rules superseded by the mockup alignment blocks (`.pos-page .max/.pos-grid/.section/.pos-context/.pos-table-chip/.pos-menu-tools/.pos-menu-tabs/.menu-grid`, `.kds-page .max/.header/.header h1/.refresh-btn/.order-card`); merged two missing properties (`flex-wrap` on `.pos-table-chip`, `flex: 1` on `.kds-page .header h1`).
- JS (kds.js): removed unused `age` variable; removed unnecessary `card.style.borderColor = ""`; simplified ticket-prep style to `font-size` only.
- Renamed comments (Phase 2/3 → POS/KDS; dropped "step 10/11" from headings).
- No IDs or tests changed. Focused tests + lint pass; CI on `c15f5b4` green.

## 0.986.27 — Step 12: login + signup + self-order + form rules
- login.html: mockup alignment (background #F5F6F8, card, title "أهلاً بيك", purple button, secondary signup link); labels "رقم الموبايل"/"الباسورد" via new keys; submit button disables during fetch, Esc closes verify help.
- signup.html: unified card styling, inputmode for phone/tables/tax, submit disables during fetch.
- self-order.html: mockup alignment (title "طاولة N", service buttons, menu cards with +, floating "شوف طلبك (N) - total" toggle).
- i18n: keys login_welcome, login_phone_label, login_password_label, signup_link, self_order_view_cart, service_waiter/bill/water/help (ar/en/ur).
- Focused tests + lint pass.

## 0.986.28 — Step 13: inventory + materials
- inventory.html: mobile layout per mockup (title "المخزون", search input, pill tabs, floating "إضافة خامة" button); CSS scoped to .inventory-page.
- materials.html: background #f4f5f8 + card polish via CSS scoped to .materials-page.
- i18n: inv_title simplified + inv_search_placeholder (ar/en/ur).
- Focused tests + lint pass.

## 0.986.29 — Step 14: dashboard + tables-qr
- dashboard.html: background #f8f9fc, rounded metric/card polish via CSS scoped to .dashboard-page.
- tables-qr.html: background #f0f2f5, rounded QR card polish via CSS scoped to .tables-qr-page.
- Focused tests + lint pass.

## 0.986.30 — Step 15: menu-admin + orders + customers + reservations
- CSS polish for .menu-admin-page, .orders-page, .customers-page, .reservations-page (background #f8f9fc, rounded cards).
- Focused tests + lint pass.

## 0.986.31 — Step 16: remaining pages
- CSS polish for remaining page classes (audit, demo, driver, promotions, recipes, settings-operations, shifts, smtp-setup, zatca).
- Part B complete.
- Focused tests + lint pass.

## 0.987.0 — Theme unification (commit 1/2)
- Added tokens --card, --sidebar, --header, --input-bg, --input-border, --text-strong, --text-subtle, --link, --overlay to :root and light theme.
- Removed hardcoded light colors from page polish CSS (steps 13-16); page backgrounds now var(--bg).
- Inventory desktop width 1200px (mobile-first, floating add button becomes static on desktop).
- Demo page aligned: 720px centered container, standard section styling.
- Converted login/signup/self-order inline styles to tokens; signup now loads theme.js.
- Focused tests + lint pass.

## 0.987.1 — Hardcoded color audit
- Added missing aliases --primary/--success/--warning (used by POS/KDS), --danger-on, --danger-strong, --overlay.
- btn-danger + modal backdrops now use tokens.
- self-order.html: body/header/cards/price/buttons/cart use tokens (dark mode fixed).
- tables-qr.html: QR card background/text/url use tokens (print stays white).
- Kept approved mockup colors: KDS navy header + next-step button, always-dark sidebar.
- Kept semantic data colors: materials red/amber dots, recipes segment bars.
- Focused tests + lint pass.

## 0.987.2 — reservation-followups late-night failure (30 December)
- Cause: the test booked `now + 2h` and then listed `riyadhDayPlus(0)`. Between 22:00 and 24:00 Riyadh (for example 22:30 on 30 December) the booking falls on the next Riyadh day, so the list for "today" did not contain it and `listed.guest_email` threw `TypeError: Cannot read properties of undefined`.
- Reproduced with a frozen-clock Jest setup file at `2026-12-30T19:30:00Z` (22:30 Riyadh): failed before the change, passed at 19:30, 20:45 and 11:00 UTC after it.
- Fix: `riyadhDayOf(new Date(when))` for the list query, and track created reservation ids to delete them in `afterAll` (no leftover rows with `branch_id = NULL`).
- Files: `backend/tests/reservation-followups.test.js`, `backend/package.json` (0.987.2), `frontend/js/nav.js`, `docs/worklog.md`, `docs/long-task-progress.md`.

## 0.987.3 — Form rules for steps 14–16 (page by page)
- Shared `frontend/js/form-rules.js` loaded on all 15 pages (dashboard, tables-qr, menu-admin, orders, customers, reservations, audit, demo, driver, promotions, recipes, settings-operations, shifts, smtp-setup, zatca):
  - side panel for `[data-panel-form]` and `.modal`/`.rman-modal` (full screen at <=640px), trigger button, first field focus;
  - Enter saves (native validation + submit), Esc closes the open panel/modal with an unsaved-changes confirm;
  - numeric keyboards for number/tel fields, Arabic-Indic digits normalized on beforeinput/input;
  - `.field-error` under the field on invalid; typed input is never cleared on error;
  - submit button locked while fetch is in flight (duplicate submit blocked), unlock after settle.
- `frontend/css/app.css`: side-panel/modal CSS, `.field-error`, `[aria-invalid]`, busy button style.
- `frontend/js/modal.js`: enhance dynamic modal body, focus first field. `frontend/js/modal-forms.js`: focus first field, dirty confirm before close.
- i18n: `form_required`, `form_invalid`, `form_unsaved`, `form_add`, `form_close` (ar/en/ur).
- Page details:
  - dashboard.html: 6 existing modals (plExpense, budget, staff, schedule, branch, branchSettings) are side panels via CSS + modal-forms; all rules apply.
  - tables-qr.html: no forms (script only).
  - menu-admin.html: side panels for categoryForm, itemForm, groupForm, linkForm; itemForm category/price errors under field. NOT DONE: inline row edit forms (category-header/item-row) stay inline.
  - orders.html: side panels for splitForm (title orders_splits) and refundForm (orders_refund); server error under amount field.
  - customers.html: customerForm side panel; edit form opens in RManModal side panel; phone/points errors under field. NOT DONE: loyaltyForm stays inline in the detail card.
  - reservations.html: inline sections (NOT DONE: side panel); added Enter saves, field errors under name/party/when/table, numeric inputmode for party, existing button lock kept.
  - audit.html: filter form only, Enter/Esc/field-error lock via shared helper.
  - demo.html: wipe form inline (destructive confirmation, not add/edit), required confirm error under field, lock.
  - driver.html: no forms.
  - promotions.html: promoForm in side panel.
  - recipes.html: categoryForm is in the categories modal (side panel via CSS); recipeForm keeps its existing on-page panel (NOT DONE: side panel); filters/targets stay inline; category name error under field.
  - settings-operations.html: side panels for accountEmailForm, unitForm, cancelReasonForm, aggChannelForm, aggMapForm; unit name error under field. NOT DONE: dynamic checklist forms stay inline.
  - shifts.html: no <form> elements; inputs already numeric; buttons already lock during fetch. NOT DONE: Enter save / Esc close / side panel (core shift actions stay inline).
  - smtp-setup.html: smtpForm, alertsForm, currencyForm in side panels.
  - zatca.html: csrForm, onboardForm, csidForm, productionForm in side panels.
- Not done overall: "basic fields only, rest under More details", last-choice defaults, long-list search, "Save and add another" (not in the six rule summary; still unimplemented).
- Added `backend/tests/form-rules.test.js` (5 tests: panel/focus, inputmodes + Arabic digits, field error + kept input, Enter/lock/unlock, Esc dirty confirm).
- Checks: `npm run lint` exit 0; focused Jest (form-rules, frontend-stage78, frontend-pages, i18n-keys, i18n-completeness, frontend-syntax, frontend-recipes, reservation-followups, pos-page) 158 passed.
- Files: frontend/js/form-rules.js (new), frontend/css/app.css, frontend/js/i18n.js, frontend/js/modal.js, frontend/js/modal-forms.js, frontend/js/reservations.js, frontend/js/menu-admin.js, frontend/js/orders-admin.js, frontend/js/customers.js, frontend/js/settings-operations.js, frontend/js/recipes.js, 15 HTML pages, backend/tests/form-rules.test.js (new), backend/package.json, frontend/js/nav.js, docs.

## 0.987.4 — UI screenshots in both themes
- `backend/scripts/ui-baseline.js`: loops `THEMES = ["light", "dark"]` and writes `OUT_DIR/<theme>/<language>/<size>/<page>.png` (and `login.png`); failures carry the theme. Journeys stay dark.
- `ui-screenshots.yml` uploads the same artifact name; artifact now contains both themes.
- Files: `backend/scripts/ui-baseline.js`, `backend/package.json` (0.987.4), `frontend/js/nav.js`, docs.

## 0.987.5 — screenshot review (self-order, tables-qr, inventory, demo)
- Ran `ui-screenshots` on `beam` (dark-only artifact: beam has no 0.987.4 yet) and on the PR branch (light + dark). Reviewed ar desktop 1366 and mobile 390 screenshots for both themes.
- self-order: general contrast good; light theme theme-toggle moon icon is very low contrast on its light button background (desktop + mobile). Dark is fine.
- tables-qr: no contrast or layout issues in either theme or size.
- inventory: desktop content spans 1031px with 39px gap to sidebar (no width bug). Mobile 390: the fixed `.inv-add-float` "إضافة خامة" button covers the first card hint text in the full-page screenshot (both themes); likely fixed-element capture artifact, verify on a real 390x844 viewport. Pager Prev/Next labels are English in the Arabic UI.
- demo: contrast good in both themes. Mobile 390 confirmation row is cramped: "اكتب WIPE للتأكيد" sits next to the "تحديد كل البيانات" button and the input has no clear label (both themes); desktop fine.
- CI on 9fc3f8d: push run 52959598654 success, pull_request run 52959704402 success.
- Files: docs, `backend/package.json` (0.987.5), `frontend/js/nav.js`.

## 0.987.6 — fix remaining screenshot review issues
- self-order: theme switch uses solid inline SVG sun/moon icons (`theme.js`) with `--text-strong` color; fixes low contrast of the thin ☾ glyph on the light button.
- demo: `#wipeForm` is a vertical flex stack (select-all button, full-width WIPE field, wipe button); buttons stretch on phones.
- inventory: `.inv-add-float` is static inside the first card on mobile (full card width), not fixed, so it no longer overlaps the hint text.
- Files: `frontend/js/theme.js`, `frontend/css/app.css`, `backend/package.json` (0.987.6), `frontend/js/nav.js`, docs.

## 0.987.7 — inventory pager labels translated
- `frontend/js/inventory.js`: both inventory pagers (items and transactions) use the existing `prev`/`next` i18n keys instead of hard-coded "Prev"/"Next", so the labels show Arabic in the Arabic UI (and English/Urdu in those languages; the keys already had ar/en/ur entries, including Urdu `پچھلا`/`اگلا`).
- Files: `frontend/js/inventory.js`, `backend/package.json` (0.987.7), `frontend/js/nav.js`, docs.

## 0.987.8 — orders pager labels translated
- `frontend/js/orders-admin.js`: the orders pager uses the existing `prev`/`next` i18n keys instead of hard-coded "Prev"/"Next", so the labels show Arabic in the Arabic UI (and English/Urdu in those languages; the keys already had ar/en/ur entries, including Urdu `پچھلا`/`اگلا`).
- Files: `frontend/js/orders-admin.js`, `backend/package.json` (0.987.8), `frontend/js/nav.js`, docs.

## 0.987.9 — orders pager summary translated
- `frontend/js/orders-admin.js`: the orders pager summary now uses the new `pager_summary` i18n key with `{page}`, `{pages}` and `{count}` placeholders instead of hard-coded "Page X / Y (N orders)".
- `frontend/js/i18n.js`: added `pager_summary` for ar (`صفحة {page} / {pages} ({count} طلب)`), en (`Page {page} / {pages} ({count} orders)`) and ur (`صفحہ {page} / {pages} ({count} آرڈرز)`).
- Files: `frontend/js/orders-admin.js`, `frontend/js/i18n.js`, `backend/package.json` (0.987.9), `frontend/js/nav.js`, docs.

## 0.987.10 — inventory transactions pager summary translated
- `frontend/js/inventory.js`: the inventory transactions pager summary now uses the new `tx_pager_summary` i18n key with `{page}`, `{pages}` and `{count}` placeholders instead of hard-coded "Page X / Y (N tx)".
- `frontend/js/i18n.js`: added `tx_pager_summary` for ar (`صفحة {page} / {pages} ({count} حركة)`), en (`Page {page} / {pages} ({count} tx)`) and ur (`صفحہ {page} / {pages} ({count} حرکات)`).
- Files: `frontend/js/inventory.js`, `frontend/js/i18n.js`, `backend/package.json` (0.987.10), `frontend/js/nav.js`, docs.

## 0.987.11 — inventory items pager summary translated
- `frontend/js/inventory.js`: the inventory items pager summary now uses the new `items_pager_summary` i18n key with `{page}`, `{pages}` and `{count}` placeholders instead of hard-coded "Page X / Y (N items)".
- `frontend/js/i18n.js`: added `items_pager_summary` for ar (`صفحة {page} / {pages} ({count} صنف)`), en (`Page {page} / {pages} ({count} items)`) and ur (`صفحہ {page} / {pages} ({count} اشیاء)`).
- Files: `frontend/js/inventory.js`, `frontend/js/i18n.js`, `backend/package.json` (0.987.11), `frontend/js/nav.js`, docs.

## 0.987.12 — kitchen “orders in progress” excludes served/ready orders
- `frontend/js/kds.js`: `renderAllDay` now skips orders whose status is `ready` or `served`, so the “Orders in progress” panel no longer aggregates dishes from orders that are already served or ready to serve.
- Files: `frontend/js/kds.js`, `backend/package.json` (0.987.12), `frontend/js/nav.js`, docs.

## 0.987.13 — simplify kds “orders in progress” logic
- `frontend/js/kds.js`: added `isPaidAndDone(order)` helper; `renderAllDay` now counts only `pending`/`confirmed`/`preparing` orders; `renderBoard` uses the helper in the station loop and board filter.
- Files: `frontend/js/kds.js`, `backend/package.json` (0.987.13), `frontend/js/nav.js`, docs.

## 0.987.14 — modal close label i18n
- `frontend/js/modal.js`: modal close button aria-label now uses `form_close` i18n key instead of hard-coded "Close".
- Files: `frontend/js/modal.js`, `backend/package.json` (0.987.14), `frontend/js/nav.js`, docs.

## 0.987.15 — mobile touch targets
- `frontend/css/app.css`: buttons are at least 44px tall on screens up to 640px.
- Files: `frontend/css/app.css`, `backend/package.json` (0.987.15), `frontend/js/nav.js`, docs.

## 0.987.16 — form-rules on inventory and materials
- `frontend/inventory.html`, `frontend/materials.html`: included `form-rules.js`.
- Files: frontend html, `backend/package.json` (0.987.16), `frontend/js/nav.js`, docs.

## 0.987.17 — inventory forecast headers i18n
- `frontend/js/inventory.js`: `renderForecast` now uses i18n keys for column labels instead of hard-coded Arabic.
- Files: `frontend/js/inventory.js`, `backend/package.json` (0.987.17), `frontend/js/nav.js`, docs.

## 0.987.18 — offline sync result toast
- `frontend/js/pos.js`: added `runOfflineSync()` that shows a toast with sent/failed counts; replaced silent `sync().then(...)` calls.
- `frontend/js/i18n.js`: added `sync_summary` key (ar/en/ur).
- Files: `frontend/js/pos.js`, `frontend/js/i18n.js`, `backend/package.json` (0.987.18), `frontend/js/nav.js`, docs.

## 0.987.19 — slow query logging
- `backend/src/db/pool.js`: `query` and wrapped clients now log queries slower than `SLOW_QUERY_MS` (default 1000ms) to the server console.
- Files: `backend/src/db/pool.js`, `backend/package.json` (0.987.19), `frontend/js/nav.js`, docs.

## 0.987.20 — attendance CSV export
- `backend/src/controllers/staff.js`: added `exportPayroll` returning CSV (name, role, days_present, hours_worked, monthly_salary) for a month.
- `backend/src/routes/staff.js`: `GET /api/staff/payroll/export?month=...`.
- `frontend/dashboard.html`, `frontend/js/dashboard.js`: added “Export CSV” button with auth fetch + download.
- `frontend/js/i18n.js`: added `payroll_export` key (ar/en/ur).
- Files: above + `backend/package.json` (0.987.20), `frontend/js/nav.js`, docs.

## 0.987.21 — simplify attendance export
- `backend/src/controllers/staff.js`: merged CSV export into `getPayroll` via `format=csv`; removed duplicate `exportPayroll`.
- `backend/src/routes/staff.js`: `/payroll/export` now delegates to `getPayroll`.
- Files: above + `backend/package.json` (0.987.21), `frontend/js/nav.js`, docs.

## 0.987.22 — fix CI audit/sample for payroll export
- `backend/tests/helpers/tenant-leak-samples.js`: added `GET /api/staff/payroll/export` sample.
- `backend/src/controllers/staff.js`: robust req.query access in getPayroll.
- `backend/src/routes/staff.js`: robust req.query in export route.
- `docs/tenant-route-audit.md`: regenerated via audit:routes.
- Files: above + version 0.987.22 + nav.js + docs.

## 0.987.23 — fix payroll export under Express 5
- `backend/src/routes/staff.js`: build a patched request view with defineProperty instead of mutating read-only req.query.
- `docs/tenant-route-audit.md`: regenerated.
- Files: above + version 0.987.23 + nav.js + docs.

## 0.987.24 — polish login/signup pages
- `frontend/login.html`: center `.btn-secondary` (flex, min-height, line-height).
- `frontend/signup.html`: add login-brand, back link, theme toggle + lang picker; reuse classes; set dir rtl.
- Files: above + version 0.987.24 + nav.js + docs.

## 0.987.25 — fix login signup button alignment
- `frontend/login.html`: force padding/flex/min-height on .btn/.btn-secondary to override app.css.
- Files + version 0.987.25 + nav.js + docs.

## 0.987.26 — clean login CSS overrides
- Reordered app.css before page styles; removed !important and inline anchor style.
- signup: fixed hidden resend form (removed inline display:flex).
- Visually checked login/signup dark + signup light.

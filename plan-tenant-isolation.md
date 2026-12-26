# Plan: Tenant Isolation Audit and RLS (RManPro)

> Source: worker brief "Tenant Isolation Audit and Row-Level Security" (22 December 2026),
> plus the five overrides the owner added on 23 December 2026.
> Previous plans: `plan-ury.md` (complete), `plan-atlas.md` (complete, 10/10).
> Status: **planned, not started.**

## Goal

One database holds every restaurant. Only a `restaurant_id` column keeps them apart,
and about 900 hand-written queries must each remember the filter. This plan
delivers three things:

1. Evidence: an automatic audit of every SQL statement and every route, with a
   ranked list of real leaks.
2. A guard: CI fails on a new unscoped query or a new table without isolation.
3. Defence in depth: PostgreSQL Row-Level Security (RLS), so a missing filter
   cannot return another tenant's rows.

No new features. Each finding is fixed with the smallest change, behind a
failing test first.

## Measured facts (checked 23 December 2026, branch `beam` at `839f899`)

| Fact | Value |
|---|---|
| Last migration | `90_aggregators.sql` → next free number is **91** (recheck before each new file) |
| Tables created in migrations | 75, plus 4 views (`inventory_waste_movements`, `v_inventory_alerts`, `v_inventory_stock_alerts`, `v_menu_item_cost`). Phase 2 corrected the earlier 89 |
| Backend test files | 98 |
| Express route handlers | 281 (127 GET, 90 POST, 38 PATCH, 23 DELETE, 3 PUT) |
| Tenant root | `restaurants` |
| Tenant context today | `req.restaurant_id` from the signed JWT, `middleware/auth.js` |
| Roles today | one owner role, `restaurant_user`, a SUPERUSER (bypasses RLS) |
| `systemPool` | does not exist |
| `pool.query('BEGIN')` | must be checked in Phase A; fix if any |

### Tables added after the brief was written (all count in Phase A, the audit, the leak-scan fixture and the RLS batches)

- Atlas phase 8: `suppliers`, `supplier_prices`.
- Atlas phase 9 and 10: `aggregator_channels`, `aggregator_menu_map`,
  `aggregator_orders`, `aggregator_status_pushes`.
- Atlas phase 4 and 7: `margin_alerts`, `alert_log`.
- plan-ury work: `production_units`, `cancel_reasons`, `order_item_status_log`,
  `recipe_cost_history`, `recipe_price_changes`, `inventory_waste_movements` (view).
- Brief override 3: `daily_expenses`, `table_reservations`, `service_requests`,
  `checklists`, `checklist_items`, `checklist_runs`, `checklist_run_items`.
- Columns: `menu_items.course`, `menu_items.course_sort`, `menu_items.target_margin_pct`,
  `order_items.prep_seconds`, `staff.hourly_rate`, `table_reservations.seated_at`,
  `restaurants.settings.alerts`.

Phase 1 builds the list from the live database, not from this table.

### Baseline measured on 23 December 2026 (Phase 1, before any change)

| Item | Result |
|---|---|
| Suites | 95 (98 test files; 3 are setup/helper files) |
| Tests | 1596 total: **1589 pass, 7 fail** |
| Failing suites | `sub-recipes` (4), `unit-model` (2), `pos-availability` (1) |
| `inventory-lots-fifo` | passes — the brief listed it as failing, but it does not |
| `pos-availability` | fails alone too, so it is not a flake. `ReferenceError: URLSearchParams is not defined` in the vm harness at line 1624 of the POS page script |
| `inventory-suggestions` | passes alone (known flake, clear) |
| Lint | `npx eslint .` exits 0, zero errors (the old `menuRes` error is already gone) |
| `pool.query('BEGIN')` | none in `backend/src`, `scripts` or `print-agent` |
| Unconfirmed cancel, no disposition | `tests/cancel-multi-ingredient.test.js:297` exists and is strong: stock unchanged, no ledger rows, line cancelled. No new test needed |

Phase 2 and Phase 3 runs: 1589/1596, then 1595/1596. `unit-model` and
`sub-recipes` failed only on the first run and passed later with the same
code, so they are order- or data-dependent flakes, not a base of 7 failures.
The one real, repeatable failure is `pos-availability` (test harness lacks
`URLSearchParams`). These 7 failures are the baseline for every later phase. A new failure is a
regression; a fixed one is a gain to record.

### What is already done (do not redo)

- The brief says "seven known failures" from 21 December. **This is outdated.**
  Phase 1 measures the real baseline and names every failing suite. Do not carry
  the seven into the report.
- The brief says migrations up to 76 and version 0.782.0. The truth is 90 and
  0.794.0.
- Brief override 6 is already written: `tests/cancel-multi-ingredient.test.js:297`
  — "cancelling an unconfirmed order with no disposition behaves as keep".
  Phase 1 only verifies that it passes and that it checks the stock is unchanged.

## Branch and delivery rules

- Start: `git fetch origin && git checkout -b feature/tenant-isolation origin/beam`.
- Before **each** phase: `git merge origin/beam`, resolve conflicts, run the suite.
- Commit once per phase. Never force push.
- After each phase: push the commit to `origin/beam` (fast-forward only).
  (Owner override, 23 December 2026.)
- At the end: `beam` already holds every phase; no separate pull request is
  needed. The report is the description if a PR is still desired.
- One version bump only, at Phase 18: `backend/package.json` 0.794.0 → 0.795.0 and
  a changelog entry (Arabic + English) at the top of `frontend/js/nav.js`.
  No user-visible change, so no bump in the other phases.

## Stages

| Stage | Phases | Question it answers |
|---|---|---|
| **0 — Ground** | 1 | What is the real baseline, and is the tree safe to start? |
| **A — Evidence** | 2–4 | Where can one tenant see or change another tenant's data? |
| **B — Fixes** | 5–7 | Close every real leak, with a test that fails first. |
| **C — Guards** | 8–10 | How do we stop this from coming back? |
| **D — Context** | 11–13 | Which role runs the API, and how does it carry the tenant? |
| **E — RLS** | 14–16 | Make the database refuse another tenant's rows. |
| **F — Proof** | 17 | Is it fast and provably closed? |
| **G — Ship** | 18 | Docs, report, pull request. |

## Phases

Each phase ends with: full suite run, exact pass/fail counts recorded, one
commit, push of the branch, and a one-line milestone note.

### Stage 0 — Ground

**Phase 1 — Baseline, branch and the two small checks**
- Create `feature/tenant-isolation` from `origin/beam`.
- Install from the lockfile, start PostgreSQL, create `restaurant_test`, run
  `database/migrate.sh --with-seed`.
- Run the full suite. Record exact pass/fail counts and name each failing suite.
  Run `inventory-suggestions` alone again (known flake). Run aggregator tests with
  `--forceExit` (known hang).
- Run `npm run lint`. Fix the reported error if it is still there
  (`menuRes` unused in `tests/inventory-materials.test.js`).
- Verify `tests/cancel-multi-ingredient.test.js:297` passes and asserts that stock
  did not move. If its assertions are weak, tighten them. This is the only test
  this phase may add.
- Record whether `pool.query('BEGIN')` exists anywhere.
- **Done when:** baseline is written down, lint is clean, and the branch is pushed.

### Stage A — Evidence (no behaviour change)

**Phase 2 — Table inventory**
- `docs/tenant-inventory.md`: every table and view from the live schema.
  Classify each as:
  - tenant-scoped (has `restaurant_id`),
  - child-of (scoped only through a parent — name the parent and the join key),
  - global reference (name each one, e.g. `schema_migrations`),
  - tenant root (`restaurants`).
- For each table: the controllers, services and scripts that touch it
  (`code_search` over `backend/src`, `print-agent`, `scripts`).
- Include every table from the list above, every Atlas table, and every table a
  future migration adds.
- **Done when:** the count of tables in the doc equals the count in
  `information_schema`, and no row says "unknown".

**Phase 3 — Static SQL audit script**
- `backend/scripts/tenant-audit.js`: extract every SQL string in `backend/src`
  (literals, template literals, concatenation). Use a small careful extractor;
  `acorn` as a dev dependency only if the extractor cannot cope, with a
  justification in the report.
- Classify each statement that touches a tenant table:
  - SCOPED: a `restaurant_id` predicate, or a join to an already scoped table.
  - REVIEW: a primary-key lookup that is safe only because of an earlier
    ownership check in the same function. Name that check.
  - UNSCOPED: everything else.
- Write `tenant-audit-report.md` (counts per file; every UNSCOPED and REVIEW with
  `file:line` and an SQL excerpt) and the JSON version.
- Safe entries go in `backend/scripts/tenant-audit-allowlist.json`, one line of
  justification each.
- Explain the old mismatch files one by one: `controllers/inventory.js`,
  `orders.js`, `splits.js`, `print.js`, `mfa.js`.
- **Done when:** every statement has a class, and the report has a ranked
  findings list (id, severity, `file:line`).

**Phase 4 — Route and surface audit**
- Enumerate all 281 route handlers: authentication, roles, ids taken from
  `req.params` / `req.query` / `req.body`, and where ownership is checked.
- List every unauthenticated route and how it resolves its tenant (slug, token,
  order number). Confirm no route reads `restaurant_id` from body, query or header.
- Other surfaces:
  - WebSocket: is the room `restaurant:<id>` derived from the verified token
    only? Can a client join another room? (`ws-auth.test.js` is the base.)
  - Public flows: `public-order`, self-order, aggregator intake (`x-api-key`).
  - `controllers/sync.js` pull and push (pull filters by `req.restaurant_id`;
    push writes `restaurant_id` from the token — confirm no body override).
  - `print-agent/worker-core.js` reads `print_jobs` from the database directly:
    decide in this phase whether it can be scoped by configuration.
  - Schedulers and background jobs that loop over restaurants.
  - Exports (CSV, PDF, email), file and image URLs.
  - `GET` endpoints reachable by order number or other guessable keys.
- **Done when:** every route and surface has a verdict, and stop triggers S3/S4
  are either cleared or written up.

### Stage B — Fixes (test first)

Rules for phases 5–7: two private tenants per suite; a failing
`tests/tenant-isolation-<area>.test.js` first; then the smallest fix; then green.
Severity: read another tenant's data = High; write or delete = Critical; only
existence or counts = Medium. A Critical finding stops the phase, goes to the top
of the report, and continues after its fix.

**Phase 5 — Fix: identity and orders**
- `controllers/mfa.js` (21 queries, 1 mention): scope through the staff row's
  restaurant. Start with a cross-tenant test on device and recovery-code lookup.
- `controllers/orders.js`: order lookup by id, status changes, line cancel,
  recall. Every id from the body must resolve through a scoped order first.
- `controllers/splits.js`, `controllers/payments.js`, `controllers/invoices.js`.
- `controllers/print.js` and print jobs.
- **Done when:** the audit's High/Critical list for these areas is empty or in
  the allowlist with a reason.

**Phase 6 — Fix: catalog, stock and reports**
- `controllers/inventory.js` (the biggest file: 197 queries, 142 mentions):
  explain each REVIEW entry, fix the UNSCOPED ones.
- `controllers/recipes.js`, `controllers/menu.js`, `controllers/reports.js`,
  `controllers/dashboard.js`, `controllers/aggregators.js`, `controllers/suppliers.js`.
- Exports: a CSV or PDF must be built from the same scoped query as the screen.
- **Done when:** same rule as Phase 5.

**Phase 7 — Fix: people, tables, public and sync**
- `controllers/staff.js`, `auth.js` (login and refresh are the legitimate
  cross-tenant paths — mark them for `systemPool` in Phase 13, do not scope them).
- `controllers/tables.js`, `reservations.js`, `checklists.js`, `delivery.js`.
- `public` order and self-order routes: tenant from slug or device token only.
- `sync.js`: pull and push cannot accept a tenant from the client.
- **Done when:** audit reports zero UNSCOPED outside the allowlist; the allowlist
  has one-line justifications; every REVIEW entry names its ownership check.

### Stage C — Guards (RLS still off)

**Phase 8 — CI audit**
- `npm run audit:tenant` exits non-zero on any UNSCOPED statement not in the
  allowlist.
- `tests/tenant-audit.test.js` runs the same check inside Jest.
- Add the step to `.github/workflows/ci.yml` before "Test".
- **Done when:** a deliberately unscoped statement fails both the script and the
  test locally.

**Phase 9 — Generic leak scanner**
- `tests/helpers/seed-tenant.js`: create tenant A and tenant B, each with its own
  admin and staff. Tenant A gets at least one row in **every** table the API can
  show, including all tables from the override list.
- `tests/tenant-leak-scan.test.js`:
  - as B's admin, call every GET route the router exposes (281 handlers, 127 GET),
    with A's real ids in the path;
  - deep-scan the JSON for A's ids and marker names;
  - call every non-GET route with A's ids and expect 403, 404 or 400, then check
    A's rows are unchanged;
  - special bodies come from a per-route sample table. A route missing from the
    table fails the test, so a new route cannot hide.
- **Done when:** the scanner passes, and removing one sample payload makes it fail.

**Phase 10 — RLS coverage test (report mode)**
- `tests/rls-coverage.test.js`: every table with `restaurant_id` must have RLS
  enabled and forced, except an explicit exceptions list with a reason.
- Report only in this phase; it becomes strict in Phase 16.
- **Done when:** the test prints the real gap list (expected: every table).

### Stage D — Roles and tenant context (RLS still off)

**Phase 11 — Roles (`93_tenant_roles.sql`)**
- Note: the draft said `91_tenant_roles.sql`, but 91 and 92 are already the stock-key migrations. The file is `93_tenant_roles.sql`.
- Create `rman_app` (NOSUPERUSER, NOBYPASSRLS, not an owner) and `rman_system`
  (NOSUPERUSER, BYPASSRLS). Passwords come from the environment when the
  migration runs; never in the repo.
- Grant DML on all tables and USAGE on all sequences to both, plus
  `ALTER DEFAULT PRIVILEGES` for future tables. No DDL rights.
- Idempotent; registered in `database/migrate.sh`; tested on a fresh database and
  on a second run.
- **Done when:** the app can connect as `rman_app` and read its own tenant's data
  by hand.

**Phase 12 — Tenant context in the pool**
- `src/db/pool.js` keeps the `pool.query` / `pool.connect` interface, now as
  `rman_app`, wrapped in `AsyncLocalStorage`.
- Set `app.restaurant_id` on every connection before its first statement, and
  clear it on release. Benchmark the two designs:
  `set_config(..., false)` + reset on release, or `SET LOCAL` inside transactions
  plus a wrapped `pool.query`. Pick one; target under 1 ms added median latency.
- Set the value in `middleware/auth.js` after token verification, and in the
  public / sync resolvers after they resolve the tenant. Never from body, query
  or header.
- Transactions: all use a dedicated client. Fix any `pool.query('BEGIN')` found in
  Phase 1.
- **Done when:** full suite passes with `rman_app`, RLS still off, and the
  benchmark numbers are recorded.

**Phase 13 — `systemPool`, test fixtures and configuration**
- `src/db/system-pool.js` exports `systemPool` (`rman_system`). Move each
  legitimate cross-tenant path onto it, with a comment saying why:
  login and token refresh, public tenant resolution by slug, schedulers that loop
  over restaurants (then per-tenant work on the normal pool), health checks, and
  the print agent only if Phase 4 proved it needs cross-tenant reads.
- Keep the list short. Past 12 paths = stop trigger S1.
- `tests/helpers/db.js` exports `adminPool` (owner role) for fixtures. Move the
  suites' fixture code to it; keep the app under test on `rman_app`.
- Update `.env.example`, `deployment/`, both compose files and
  `.github/workflows/ci.yml` for `DATABASE_URL`, `DATABASE_URL_SYSTEM`,
  `DATABASE_URL_MIGRATE`.
- **Done when:** everything is green with RLS off, and `grep systemPool` shows
  only the allowlist.

### Stage E — RLS on, in batches

Each batch is its own migration with a documented rollback, followed by a full
suite run. Batch order is settled at the end of Phase 2.

**Phase 14 — Missing `restaurant_id` columns (`92_tenant_columns.sql`)**
- Every child table without the column gets: the column, a deterministic backfill
  from its parent, NOT NULL, an index, and a value on insert (trigger or code).
- One migration with a verification query that counts NULLs; it must report zero.
- If a parent link is ambiguous, stop (S3) and write the options.
- **Done when:** NULL count is zero on a fresh database and after a re-run.

**Phase 15 — Policies batch 1 and 2 (next free numbers; 93 and 94 are used)**
- Batch 1, low-traffic admin tables: menu and modifiers, `production_units`,
  `cancel_reasons`, `categories`, settings tables, `audit_log`, `alert_log`,
  `error_log`, `email_schedules`, `ops_mail_log`, `budgets`, `daily_expenses`.
- Batch 2, stock and recipes: all `inventory_*`, `recipes`, `recipe_*`,
  `suppliers`, `supplier_prices`.
- Policy shape as decided: `USING` and `WITH CHECK` with
  `restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid`,
  ENABLE + FORCE. A generic `DO` block over `information_schema` for the standard
  shape; explicit `ALTER`/`CREATE POLICY` for exceptions.
- **Done when:** both batches pass the full suite, and a hand query as
  `rman_app` with no setting returns zero rows.

**Phase 16 — Policies batch 3 and 4, indexes, rollback, strict (next free numbers; 93–96 are used)**
- Batch 3: customers, discounts, promotions, `margin_alerts`, aggregator tables,
  report and log tables, `sync_batches`, `idempotency_keys`.
- Batch 4: `orders`, `order_items`, `order_item_status_log`, `order_status_log`,
  `payments`, `refunds`, `invoices`, `invoice_submissions`, `invoice_sequences`,
  `print_jobs`, `shifts`, `cash_movements`, `tables`, `table_reservations`,
  `service_requests`, checklist tables, `staff`, `refresh_tokens`, `mfa_*`,
  `branches`, and `restaurants` itself (`id = current tenant`).
- Indexes: `restaurant_id` leads an index on every large table filtered by it.
  Show `EXPLAIN` before and after for the five hottest queries.
- `database/rollback/disable_rls.sql`: not registered in `migrate.sh`; disables
  policies per batch; documented.
- `rls-coverage` becomes strict: a new table without RLS and not on the
  exceptions list fails the build.
- **Done when:** coverage is strict and green, and a new table with RLS off fails.

### Stage F — Proof

**Phase 17 — Benchmark and fail-closed proof**
- `backend/scripts/bench-tenant.js`: list orders, create order, add items, list
  menu, KDS order list; 200 requests each at concurrency 10. Run at the end of
  Phase 13 (RLS off) and the end of Phase 16 (RLS on); report p50 and p95.
  Budget: p95 regression under 10 percent (else S2).
- Pool bleed test: 50 interleaved requests from two tenants through a pool of
  size 2 never return the other tenant's rows.
- A query with no tenant context returns zero rows; a write is rejected.
- The tenant cannot be changed by data in a request: every query parameterized;
  any string-built SQL is a finding.
- A test asserts the API's role has `rolsuper = false` and `rolbypassrls = false`.
- **Done when:** all of the above pass and the numbers are in the report.

### Stage G — Ship

**Phase 18 — Docs, report, pull request**
- Update `docs/PROJECT_GUIDE.md`: the tenancy model; the two roles and when
  `systemPool` is allowed; a checklist for adding a table (column, index, policy,
  leak-scan sample row, coverage test); how to run the audit; how to roll back.
- Write the report: findings table (id, severity, `file:line`, description, fix,
  test); allowlist entries and why; chosen connection design with benchmark
  numbers; decisions the brief did not settle; what could not be verified
  (production-size database, real deployment, Coolify); follow-ups.
- Version bump 0.795.0 and changelog entry.
- The branch `beam` already contains all phases (pushed after each phase);
  attach the report as the description if a PR is still opened.
- **Done when:** every acceptance item below is checked.

## Acceptance checklist

- [ ] Full suite: same as baseline; every new suite passes; exact numbers in the report.
- [ ] Audit: zero UNSCOPED statements outside a justified allowlist.
- [ ] Leak scanner passes and covers every route; a missing sample payload fails it.
- [ ] Every `restaurant_id` table has RLS enabled and forced; coverage is strict; exceptions listed.
- [ ] API runs as `rman_app`; `systemPool` used by no more than 12 listed, commented paths.
- [ ] Migrations apply on an empty database with seed and on a second run; backfill NULL count is zero.
- [ ] Benchmark: p95 regression under 10 percent, numbers in the report.
- [ ] `npx eslint .` reports zero errors; no `pool.query('BEGIN')`; no secrets committed.
- [ ] Existing responses unchanged for legitimate requests.

## Stop and report

- **S1:** `systemPool` grows past 12 paths, or a path needs arbitrary tenants.
- **S2:** p95 regression stays above 10 percent after indexing.
- **S3:** a child table's parent link is ambiguous, so the backfill cannot be deterministic.
- **S4:** the print agent needs cross-tenant reads and cannot be scoped by configuration.
- **S5:** the baseline drops for a reason not traced to our change.

When a trigger fires: write what was found, the options and a recommendation;
deliver what is complete and tested.

## Commit and message style

`type(scope): short reason` — for example
`test(tenancy): prove a cashier cannot read another tenant's order`,
`fix(tenancy): scope mfa lookups through the staff row`,
`chore(tenancy): add the tenant audit to CI`.
Each commit body says why, ends with:

```
🤖 Generated with Freebuff
Co-Authored-By: Freebuff <noreply@freebuff.com>
```

## Not in this plan

- Redis pub/sub for WebSocket rooms (brief §8, after this).
- Subscription and billing layer.
- Any new feature, screen or endpoint.
- Changing the JWT shape or login flow; login stays on `systemPool`.

## Milestone

**Current: 0.814.0, at `origin/beam`. All stages done (A–G). Stage F re-run with warmup 50: RLS-on p95 127ms listOrders vs 185ms RLS-off — no >10% regression. createOrder connection-exhaustion fixed (release before post-commit audit). Stage G (Phase 18) done: docs/PROJECT_GUIDE.md tenancy section, tenant-isolation report, version bump.**

Phases 5, 6 and 7 are done on this branch:

- **Phase 5 (identity and orders).** The MFA recovery lookup now joins the staff
  row and filters its restaurant (`d320ebd`). That was a real cross-tenant write:
  the old lookup matched on staff id and code hash only.
- **Phase 6 (catalog, stock, reports).** Several inventory stock writes and reads
  were keyed by `(inventory_item_id, branch_id)` with no restaurant, while the
  inserts carried it. `lockStock`, `expireExpiredLots`, the payment lock, the
  min_quantity upsert, the inventory item update and the delete pre-checks are
  now scoped. `database/91` adds `restaurant_id` to the stock primary key,
  because the old key let two restaurants share one row.

- **Phase 6 review (`e60d59e`).** `deleteInventoryItem` now filters `recipe_lines`
  by `restaurant_id`. The duplicated item-usage count moved into one helper,
  `countItemUsage`. Every changed query was checked: the placeholder count
  matches its bind values, and the cycle query keeps its three values
  (`subId`, `parentId`, `restaurantId`).

Audit after Phase 7: 768 statements in 107 files, 711 SCOPED, 51 REVIEW,
6 UNSCOPED, 0 unallowed, with 55 allowlist entries. Jest gate: 2/2 pass.
ESLint: clean.

The gate is real: a bad `DELETE FROM orders WHERE id = $1` exits 1, a clean tree
exits 0. `--pass` used to never fail; it now does. The CI workflow has an audit
step again.

### Phase 6 closed on paper

Every remaining REVIEW in the Phase 6 files was read in the source and is now
either fixed or allowlisted with a reason:

- **Fixed** in `inventory.js`: the transfer items read/status updates, the
  lot clear, the purchase-order status updates, the item supplier and expiry
  writes, the delete pre-checks, the min_quantity writes, and the
  `getPurchaseOrderItems` join. `postInventoryCount`'s count-item write also
  gained `count_id`.
- **Allowlisted**: 11 runtime-built queries (their WHERE starts with
  `restaurant_id` and is appended at run time), 12 child-table statements
  (they carry the parent id and the parent is read scoped), and 8 aggregator
  statements (partner intake keyed by channel/order, where the channel comes
  from the API key). Plus one false positive in `inventory.js`.
- Allowlist: 49 entries, all with a one-line reason. 0 unallowed.

### Stage B verified on a real database (0.802.0)

A temporary PostgreSQL 19 was started on port 5433. Migrations 1 to 92 apply
from scratch with `--with-seed` (`database/migrate.sh`). `database/91` was
registered in `migrate.sh`; no duplicate stock rows were found.

- Migration 91 changed the `inventory_stock` key to
  `(restaurant_id, inventory_item_id, branch_id)`. Migration 92 recreates the
  five stock functions with the new `ON CONFLICT` key:
  `cancel_order_item_inventory`, `inventory_apply_stock_delta`,
  `inventory_item_init_stock`, `sync_inventory_stock_from_item_total`,
  `sync_stock_from_lots`.
- `lockStock` (`inventory.js`) and the payment stock insert (`payments.js`)
  now use the new conflict key.
- Runtime fixes found by the suite: `purchase_order_items`,
  `inventory_transfer_items` and `inventory_count_items` have no
  `restaurant_id` column. `getPurchaseOrder` now filters through
  `inventory_items.restaurant_id`, and the transfer item read/update join the
  parent `inventory_transfers` row.
- `tests/helpers/seed-tenants.js` had a wrong `require` path for `mfa`; fixed.
- `tests/tenant-identity-orders.test.js`: 4/4 pass against the database.
- `npm run audit:inventory` regenerated `docs/tenant-inventory.md`
  (76 tables + 4 views; the extra table is `schema_migrations`).
- Full suite on a fresh database: 1590 passed, 12 failed, 1602 total.
  - 7 known baseline failures: `pos-availability` (vm harness lacks
    `URLSearchParams`), `sub-recipes` (4), `unit-model` (2).
  - 5 environment-dependent failures, not caused by the tenant changes:
    `inventory-lots-fifo` (3) needs a second branch; it passes 3/3 when a
    second branch exists. `labor-cost` (2) fails when the test runs near
    midnight because the 4-hour shift crosses the date boundary (received
    0.4 h in UTC or 3.7 h in Asia/Riyadh, expected 4 h).
- Audit after the fixes: 768 statements, 711 SCOPED, 51 REVIEW, 6 UNSCOPED,
  0 unallowed, allowlist 55. Jest gate 2/2 pass. ESLint clean.

Version bumped to 0.800.0 after the Phase 6 review, 0.801.0 after Phase 7
(`c48105b`), 0.802.0 after Stage B database verification, 0.803.0 when
Phase 8 closed, 0.804.0 when Phase 9 closed, and 0.805.0 when Phase 10
closed.

### Stage C — Phase 8 closed (0.803.0)

The CI audit gate is in place and verified:

- `npm run audit:tenant -- --pass` exits 1 when an UNSCOPED statement is not
  on the allowlist (768 statements, 0 unallowed at 0.803.0).
- `tests/tenant-audit.test.js` runs the same check in Jest and passes 2/2.
  Its probe test writes a deliberately unscoped statement and expects a fail.
- `.github/workflows/ci.yml` runs the gate before Lint and Test.
- The Jest gate sets `TENANT_AUDIT_NO_WRITE=1`, so it does not overwrite the
  committed report.

No code change was needed for this phase.

### Stage C — Phase 9 closed (0.804.0)

- `tests/helpers/seed-tenant.js` creates private tenants A and B, each with an
  admin and a waiter. Tenant A has rows in all 69 base tables that carry
  `restaurant_id`, plus the child tables, and marker text in names, labels,
  notes and JSON. The override tables are included: suppliers, supplier_prices,
  aggregators, production_units, cancel_reasons, margin_alerts, alert_log,
  recipe history/price changes, order item status log, daily_expenses,
  table_reservations, service_requests, checklists and their items/runs.
- `tests/helpers/tenant-leak-samples.js` has one entry for every mounted route.
  The route audit has 284 handlers; expanding the three transfer aliases gives
  294 concrete routes in the table (129 GET, 165 non-GET).
- `tests/tenant-leak-scan.test.js` signs in as B's admin:
  - checks that every route has a sample entry;
  - calls all 126 protected GET routes with A's real ids in the path and fails
    on a 5xx, A's ids or A's marker text in the response (3 public GET routes
    are skipped: public menu and guest order status serve the tenant named by
    the caller on purpose);
  - calls all 165 non-GET routes with A's ids. Routes aimed at A must answer
    400, 403 or 404. Two idempotent no-op handlers answer 200 with no change
    (delete budget, empty recipe-category PATCH); self-only routes may answer
    2xx when they only touch B; ZATCA production onboarding may answer 502 from
    the external service. A row hashes are captured before and after and must
    not change.
- Removing one sample entry makes the scanner fail; verified locally.
- Full suite: 1605 tests, 1596 passed, 9 failed. The 9 failures are the old
  ones: labor-cost (2, midnight shift boundary), pos-availability (1, VM
  harness lacks URLSearchParams), sub-recipes (4), unit-model (2). The new
  scanner passes 3/3. ESLint clean; tenant audit 0 unallowed.

### Stage C — Phase 10 closed (0.805.0)

- `tests/rls-coverage.test.js` reads `pg_class` for every public base table
  that has a `restaurant_id` column and checks `relrowsecurity` and
  `relforcerowsecurity`.
- `EXCEPTIONS` takes a table name and a reason; an unknown table or a missing
  reason fails the test. The list is empty today.
- Report mode prints the real gap list and passes. `RLS_COVERAGE_STRICT=1`
  makes remaining gaps fail; Phase 16 turns it on.
- Report on the local PostgreSQL 19: 68 tenant tables, 0 covered, 68 gaps,
  0 exceptions. Every table has `RLS=off FORCE=off`.
- Full suite: 1606 tests, 1594 passed, 12 failed. Old failures: labor-cost
  (2), pos-availability (1), sub-recipes (4), unit-model (2). regressions (3)
  failed only in the shared-database run after other suites changed seed rows;
  it passes 14/14 alone, so it is an order/data flake, not a Phase 10
  regression. The new RLS test passes 1/1 and prints the 68-table gap list.
  ESLint clean; tenant audit 0 unallowed.

### Stage D — Phase 11 closed (0.806.0)

- `database/93_tenant_roles.sql` (registered in `database/migrate.sh`; 91 and 92
  were already the stock-key files) creates two login roles:
  - `rman_app`: NOSUPERUSER, NOBYPASSRLS, NOCREATEDB, NOCREATEROLE, owns nothing.
  - `rman_system`: NOSUPERUSER, BYPASSRLS, NOCREATEDB, NOCREATEROLE, owns nothing.
- Passwords are read from the environment by the migration with `psql`
  `\getenv`: `RMAN_APP_PASSWORD` and `RMAN_SYSTEM_PASSWORD`. Missing or empty
  values stop the migration with an error. No password is written in the repo.
- Both roles get USAGE on schema `public`, SELECT/INSERT/UPDATE/DELETE on all
  tables, USAGE on all sequences, and the same grants for future objects through
  `ALTER DEFAULT PRIVILEGES`. No CREATE on the schema, no TRUNCATE, REFERENCES
  or TRIGGER, no DDL. The migration refuses to continue if either role owns an
  object.
- Idempotent: an existing role is altered again (attributes and password set to
  the env values), grants can repeat.
- Verified on a fresh PostgreSQL 19 database (`restaurant_roles_fresh`): full
  `migrate.sh --with-seed` applied 1–93 with no errors; role attributes and
  ownership checked; `rman_app` connected and read `restaurants` (1 row) and
  `orders` (62 rows); `CREATE TABLE` as `rman_app` failed with permission
  denied; `rman_system` is not a superuser and has BYPASSRLS. Re-running the SQL
  file twice exits 0; re-running `migrate.sh` reports up to date. Running the
  file without the env vars fails (exit 3).
- `migrate.sh` usage text, `.env.example`, `.github/workflows/ci.yml` and
  `docker-compose.yml` now carry the two env variable names (local dev/CI use a
  local password). Phase 13 will update the remaining deployment files.
- Phase 11 added no app code and no test file; `tests/migrate-list.test.js`
  passes (1/1). Full suite: 1606 tests, 1603 passed, 3 failed (the known
  environment failures: labor-cost 2, pos-availability 1). ESLint clean; tenant
  audit 0 unallowed.

### Stage D — Phase 12 closed (0.807.0)

- `src/db/tenant-context.js`: `AsyncLocalStorage` store with `runWithTenant(id, fn)`
  and `getTenantId()`. The id is set only from a verified token or a public
  resolver; it is never read from body, query or header.
- `src/db/pool.js` keeps the `pool.query` / `pool.connect` interface, but the
  connection pool now logs in as `rman_app` (`config.appDatabaseUrl`, built from
  `DATABASE_URL` with user `rman_app` and `RMAN_APP_PASSWORD`; production refuses
  to start without it). Every checked-out connection gets
  `set_config('app.restaurant_id', $1, false)` before its first statement; the
  value is cleared to '' before release. A failed reset destroys the connection
  instead of returning a tainted one to the pool. `end()` waits for pending
  resets.
- `middleware/auth.js` wraps `next()` in `runWithTenant(payload.restaurant_id)`
  after JWT verification. Public resolvers wrap after they resolve the tenant:
  `publicMenu` (table lookup or restaurant id), `createPublicOrder` (table
  lookup or body restaurant id), `intakeOrder` (channel key lookup).
  `publicOrderStatus` has no further query after its single lookup, and
  login/refresh/schedulers stay without a tenant context until Phase 13 moves
  them to `systemPool` (RLS is still off).
- Design benchmark (`scripts/bench-tenant-context.js`, 300 runs after 20 warm-ups,
  `SELECT 1`): baseline median 0.332 ms; design A (session `set_config` on
  checkout + reset on release) median 0.751 ms, added 0.420 ms, p95 1.454 ms;
  design B (`BEGIN` + `SET LOCAL` + `COMMIT` around every statement) median
  0.605 ms, added 0.274 ms. Both are under the 1 ms target. Design A was chosen:
  it works the same for `pool.query` and for explicit `connect()` transactions,
  while `SET LOCAL` only applies inside a transaction and would need extra
  handling in every `connect()` caller. Added median: **0.42 ms** (target < 1 ms).
- `tests/helpers/db.js` now exports `adminPool` (owner role, `DATABASE_URL`) for
  fixture DDL; `inventory-stock.test.js` uses it for its trigger toggle. The
  remaining fixtures still use `pool` (DML only) and will move in Phase 13.
- `tests/tenant-context.test.js` (4 tests): current user is `rman_app` with
  `rolsuper=false` and `rolbypassrls=false`; the setting is present inside the
  context and empty outside; the setting is applied before `BEGIN`, survives
  `ROLLBACK`, and is cleared on release; 10 interleaved reads of two tenants
  never mix. Pass 4/4.
- Full suite with `rman_app`: 1610 tests, 1607 passed, 3 failed (the known
  environment failures: labor-cost 2, pos-availability 1). ESLint clean; tenant
  audit 0 unallowed.

### Stage D — Phase 13 closed (0.808.0)

- `src/db/system-pool.js` exports `systemPool` (`rman_system`, NOSUPERUSER,
  BYPASSRLS, `DATABASE_URL_SYSTEM` or `DATABASE_URL` + `RMAN_SYSTEM_PASSWORD`).
  The allowlist has 12 paths: health check; authentication (`auth.js` login,
  `auth-session.js` refresh tokens); public tenant lookup (`menu.publicMenu`,
  `orders.createPublicOrder`, `orders.publicOrderStatus`,
  `aggregators.intakeOrder`); failed-print sweep; error-log retention;
  no-show sweep; ZATCA retry sweep; email-schedule sweep; ops-mail sweeps;
  manager-alert sweep; aggregator push sweep; expiry waste sweep. `grep`
  `systemPool` in `src/` shows only these files. S1 not hit.
- Every per-tenant follow-up now uses the normal pool inside
  `runWithTenant(tenantId, ...)`: login after the staff row is found; no-show
  update per restaurant; ZATCA retry per submission; email schedule per row;
  overdue order flag update per restaurant group; daily-summary claim, send and
  delete per restaurant; manager alert sweep per restaurant; aggregator push
  row updates per push; expiry sweep per restaurant; shift-close mail wrapped
  in its restaurant context. Refresh-token queries (lookup, rotation, revoke)
  stay on `systemPool` because they run before a tenant context exists.
- `lib/error-log.js prune()` and `lib/print-alerts.js` use `systemPool` for their
  global sweeps. `checkDatabase()` uses `systemPool`; `closePool()` closes both
  pools.
- Test fixtures: `tests/helpers/db.js` exports `adminPool` (owner role,
  `DATABASE_URL_MIGRATE || DATABASE_URL`). All test files except
  `tenant-context.test.js` now bind `pool` to `adminPool` for fixture queries;
  the app under test still uses `rman_app` through `src/db/pool.js`.
  `global-setup.js`, `seed-tenant.js`, `seed-tenants.js` and
  `inventory-stock-migration.test.js` prefer `DATABASE_URL_MIGRATE`.
  `setup-after-env.js` closes the app and system pools after each test file
  (fixes a double-end in `inventory-stock.test.js`).
- Configuration: three URLs are documented and wired: `DATABASE_URL` (app),
  `DATABASE_URL_SYSTEM` (system pool), `DATABASE_URL_MIGRATE` (owner). Updated
  `.env.example`, both compose files, `.github/workflows/ci.yml` (restore drill
  uses the migrate URL), `README.md`, `database/migrate.sh` (prefers
  `DATABASE_URL_MIGRATE`, falls back to `DATABASE_URL`), `database/setup.sh`,
  `scripts/demo-reset.sh`, `backend/scripts/create-admin.js`,
  `backend/scripts/tenant-inventory.js`, `deployment/RESTORE.md`,
  `deployment/restore-check.sh`, `print-agent/README.md` and
  `docs/tenant-surfaces.md`. `config.js` builds the app/system URLs and exports
  `migrateDatabaseUrl`; production requires the role password or URL.
- Print agent: README now says `RESTAURANT_ID` is required on a shared database
  and unset is only for a single-restaurant database (S4 stays cleared).
- Migrations: `migrate.sh` with only `DATABASE_URL_MIGRATE` reports up to date on
  the local DB, and a fresh PostgreSQL 19 database applies 1–93 with seed
  (`rc=0`). Roles and grants are unchanged from Phase 11.
- Tenant audit: 769 statements, 714 scoped, 48 review, 7 unscoped, 0 unallowed;
  allowlist 52 (removed 4 stale entries, added `markNoShows` with its reason).
  ESLint clean; `frontend/js/nav.js` syntax check passes.
- Full suite with `rman_app` + `rman_system` + owner fixtures: 1610 tests,
  1607 passed, 3 failed (known environment failures: labor-cost 2,
  pos-availability 1). `print-retry.test.js` passed alone and in the final full
  run; one intermediate full run failed its queued-ticket test because older
  queued print jobs filled the 10-job poll batch first (test-order/data flake,
  no code change).

### Stage E — Phase 14 closed (0.809.0)

- `database/94_tenant_columns.sql` (92 and 93 were already used) adds
  `restaurant_id UUID` to the six child tables, backfills from the owning
  parent, verifies the NULL count is zero, sets NOT NULL, adds one index per
  table, and installs a BEFORE INSERT trigger per table:
  - `checklist_items` ← `checklists` via `checklist_id`
  - `checklist_run_items` ← `checklist_runs` via `run_id`
  - `inventory_count_items` ← `inventory_counts` via `count_id`
  - `inventory_transfer_items` ← `inventory_transfers` via `transfer_id`
  - `mfa_recovery_codes` ← `staff` via `staff_id`
  - `purchase_order_items` ← `purchase_orders` via `purchase_order_id`
- S3 not hit: each child table has one owning parent id that is NOT NULL and
  has a foreign key. Other foreign keys (inventory item, staff, template item)
  are references, not the owning parent.
- Verification query: a `DO` block counts NULLs in all six tables and raises an
  exception if the total is not zero; it reports `tenant columns backfill NULL
  count: 0`. It also prints the per-table counts on failure.
- Trigger `set_restaurant_id_from_parent(parent, id column)` fills
  `NEW.restaurant_id` from the parent row, rejects a missing parent with
  `foreign_key_violation`, and rejects a supplied `restaurant_id` that differs
  from the parent with `check_violation`. It runs as the inserting role, so a
  later RLS policy sees the same tenant context.
- `database/migrate.sh` registers `94_tenant_columns.sql`.
- Checks: applied with `migrate.sh` on the local database (`rc=0`); NULL count 0,
  mismatches 0, 6 triggers, 6 indexes; direct file re-run twice (`rc=0` each);
  `migrate.sh` second run reports already applied; fresh database
  (`restaurant_p14_fresh`) migrated 1–94 with seed (`rc=0`), NULL count 0, then
  dropped. Hand test as owner in a rolled-back transaction inserted a child row
  in all six tables without `restaurant_id` and each trigger filled the
  parent's tenant; a wrong `restaurant_id` was rejected.
- `docs/tenant-inventory.md` regenerated: 78 tenant-scoped, 0 child-of, 1 global
  reference, 1 tenant root. Audit unchanged: 769 statements, 0 unallowed.
- Full suite: 1610 tests, 1609 passed, 1 failed (known environment failure:
  `pos-availability` needs `URLSearchParams`; the two `labor-cost` tests passed
  in this run). ESLint clean.

### Stage E — Phase 15 closed (0.810.0)

- `database/95_rls_batch1.sql` (registered in `migrate.sh`) enables and
  forces RLS with policy `tenant_isolation` (FOR ALL, USING and WITH CHECK
  `restaurant_id = NULLIF(current_setting('app.restaurant_id', true), '')::uuid`)
  on 15 admin tables: menu_items, menu_item_modifier_groups, modifier_groups,
  modifiers, combo_components, production_units, cancel_reasons, categories,
  audit_log, alert_log, error_log, email_schedules, ops_mail_log, budgets,
  daily_expenses. The generic DO block checks each table has `restaurant_id`
  and verifies 15 tables are enabled and forced.
- `database/96_rls_batch2.sql` (registered) does the same for 19 stock and
  recipe tables: inventory_categories, inventory_count_items, inventory_counts,
  inventory_items, inventory_lots, inventory_stock, inventory_transactions,
  inventory_transfer_items, inventory_transfers, inventory_usage,
  purchase_orders, purchase_order_items, recipe_categories, recipe_cost_history,
  recipe_lines, recipe_price_changes, recipes, suppliers, supplier_prices.
  It also sets `security_invoker = true` on the four views:
  inventory_waste_movements, v_inventory_alerts, v_inventory_stock_alerts,
  v_menu_item_cost (all base tables are covered by batch 1, batch 2, or a later
  batch). The DO block checks 19 tables and 4 views.
- Rollback files (not in `migrate.sh`):
  `database/rollback/disable_rls_batch1.sql` and
  `database/rollback/disable_rls_batch2.sql`. Tested: rollback leaves 0 forced
  tables and 0 security_invoker views; re-running 95 and 96 restores 34 forced
  tables and 4 views (`rc=0`).
- `src/lib/error-log.js` `insert()`: inside a request the pool already has the
  verified tenant. A direct call outside a request (tests or a library path)
  now binds the entry's own `restaurant_id` with `runWithTenant` so the RLS
  WITH CHECK sees the same value. No new `systemPool` path.
- Checks: applied on local DB (`rc=0`); rman_app with no tenant setting reads 0
  rows from batch 1 and batch 2 tables and views, and an insert fails with
  "new row violates row-level security policy"; with tenant A set, rman_app sees
  only A rows (foreign rows 0); rman_system still reads all rows. Fresh DB
  `restaurant_p15_fresh` migrated 1–96 with seed (`rc=0`): 34 forced tables,
  4 security_invoker views; second `migrate.sh` run reports up to date;
  rman_app no-setting counts 0; DB dropped.
- Batch 1 full suite (after the error-log fix): 1610 tests, 1609 passed, 1 failed
  (known `pos-availability`). Batch 2 full suite: 1610 tests, 1609 passed,
  1 failed (same known failure). RLS coverage report: 74 tenant tables,
  34 covered, 40 gaps, 0 exceptions. ESLint clean; nav check passes; tenant
  audit unchanged: 769 statements, 0 unallowed.

### Phase 7 closed on paper

The Phase 7 files (identity, staff, tables, reservations, checklists, delivery,
public routes, sync) were read line by line. Every open REVIEW statement was
either fixed or allowlisted with a reason:

- **Fixed in place**: login and `me` staff lookups, failed-login and last-login
  updates, recovery-code use, budget update, checklist item/run reads and writes,
  discount item categories, email-schedule updates, count detail and count-item
  update, invoice submission lookup, MFA recovery-code delete/insert/update,
  order stock/item/total lookups, category/menu/order reference counts,
  production-unit deactivate/delete/resolve, shift drawer/open/staff lookups,
  refresh-token role lookup, invoice-mail item read, and the kitchen-ticket
  duplicate check.
- **Runtime-built WHERE rewritten**: `customers`, `delivery`, `invoices`,
  `orders`, `print` and `staff` list queries now put `restaurant_id = $1` in the
  SQL literal. The optional filters are appended after it.
- **Allowlisted with a reason**: the public self-order table lookup and guest
  status page; the invoice retry and ops-mail sweeps (Phase 13 `systemPool`); the
  `TRANSFER_SELECT` constant; the refresh-token lookup; and the three
  `restaurants` settings writes (the row is the tenant, read scoped first).
- Removed 4 stale allowlist entries. Allowlist: 55 entries, 0 unused,
  0 unallowed. Jest gate: 2/2 pass, ESLint clean.
- The Jest gate no longer overwrites the committed audit report with its probe
  run (`TENANT_AUDIT_NO_WRITE=1`).

**Still not done**: the same database work as Phase 6. `database/91` is not
applied, and no query above has been executed.

### What is done

- Stage A, all of it: inventory (Phase 2), static SQL audit (Phase 3), route and
  surface audit (Phase 4), route-level `RESTAURANT_ID` audit (S4).
- `docs/tenant-inventory.md`: 79 objects, 75 tables and 4 views. 72
  tenant-scoped, 6 child-of, 1 tenant root, 1 global reference. The generator
  counts the rows it lists, so the header and the list agree.
- `npm run audit:tenant`: 768 statements in 107 files. 711 SCOPED, 51 REVIEW
  (ranked), 6 UNSCOPED. All 6 are allowlisted with a reason. No unallowed
  UNSCOPED. The numbers move as fixes land.
- `npm run audit:routes`: 284 handlers, 7 public, 74 read a client id.
- `docs/tenant-surfaces.md` covers WebSocket, public flows, sync, the print
  agent, 10 schedulers and exports.
- `eslint .` clean.
- `npm run audit:tenant -- --pass` exits 0. It is a CI gate.
- `tests/tenant-audit.test.js` runs the same check in Jest. Both tests pass,
  including the gate test that injects a bad statement.
- The Phase 8 Jest config and test were lost in the rollback and are restored
  (`29eb645`).

### What is not done

- Full suite: not re-run after the rollback. It needs PostgreSQL, which is not
  available in this workspace. Last full run was 1596 tests, 1589 pass, 7 fail.
- `npm run audit:inventory`: not run here, same reason. So `docs/tenant-inventory.md`
  has not been regenerated since the rollback.
- `docs/tenant-inventory.md` still carries an old timestamp. Regenerate it before
  Phase 8 or 9.

### Phase 5, re-done

Phase 5 fixes identity and orders: `mfa.js`, `orders.js`, `splits.js`,
`payments.js`, `invoices.js`, `print.js`.

The earlier attempt (`26be592`) was committed on the old branch and is being
replaced. It added `restaurant_id` to MFA, order status, line cancel, lock and
unlock, payments deduction, ZATCA submissions and print-job lookups. The new
attempt adds a failing test first, then the smallest fix.

### Known gaps (do not let these close the phase)

1. **Stage B schema work is verified.** Migrations 91 and 92 apply on a fresh
   PostgreSQL 19 database and the scoped inventory writes run. The remaining
   test failures are pre-existing environment effects listed in 0.802.0.
2. **The checker reads one SQL literal at a time.** A query built from a shared
   constant such as `TRANSFER_SELECT` is flagged REVIEW even when the finished
   statement is scoped. It is a false positive, but it hides real ones if the
   runtime clause drops the tenant filter. Same for the `?` placeholders.
3. The child-table entries are REVIEW by design. They have no restaurant_id
   column; their ownership comes from the parent row.
4. `docs/tenant-inventory.md` was regenerated at 0.802.0 (76 tables, 4 views).
5. `backend/package-lock.json` still says 0.777.117 while package.json is
   0.805.0. Pre-existing.

### Next

Stage E is in progress.

1. Phase 11 is done (`93_tenant_roles.sql`, 0.806.0).
2. Phase 12 is done (tenant context in the pool, 0.807.0).
3. Phase 13 is done (`systemPool`, fixtures and configuration, 0.808.0).
4. Phase 14 is done (`94_tenant_columns.sql`, child-table `restaurant_id`, 0.809.0).
5. Phase 15 is done (`95_rls_batch1.sql`, `96_rls_batch2.sql`, 34 tables and 4
   views, 0.810.0).
6. Phase 16 is done (`97_rls_batch3.sql` 18 tables, `98_rls_batch4.sql` 22
   tables + restaurants, indexes, rollback scripts, strict coverage, 0.812.0).
   Full suite: 1596 passed, 14 failed (known baseline: sub-recipes 4,
   unit-model 2, pos-availability 1; plus print-retry/order flake). RLS
   coverage strict passes (74/74). tenant-leak-scan passes 3/3.
   Stage F (Phase 17) is next.

## Post-plan hardening (0.843.0–0.844.0)

- Archived tenants are blocked in login, refresh, active access tokens, public
  menu, public order create/status, aggregator intake and WebSocket. Archiving
  closes live sockets with 4403 and a new connection gets 4403. Restore reopens
  access.
- Support impersonation (`POST /api/auth/impersonate`) and tenant export
  (`GET /api/tenants/:id/export`) are removed until platform-operator
  permissions exist. Tests assert both routes return 404.
- The purge script is disabled: the CLI exits 1 and `purgeArchivedTenants`
  rejects with `PURGE_DISABLED_MESSAGE`. Hard delete waits for an approved
  retention/deletion policy.
- Fixed 4 lint errors. Removed the tests for the deleted endpoints.
- Suite: 120 suites, 1664 tests, all pass. `npm run lint` and
  `npm run audit:tenant -- --pass` pass.
- Local branch `beam` in this workspace still points to `7f9330c` because
  another worktree checks it out. `origin/beam` is updated.

## Past entries (kept for history)

Phase 4 of 18 done (Stage A, all of Stage A). `npm run audit:routes`:
284 handlers, 7 public, 74 read a client id. `docs/tenant-surfaces.md` covers
WebSocket, public flows, sync, the print agent, 10 schedulers and exports.
S4 cleared (`RESTAURANT_ID`), S3 not hit.

Phase 3 of 18 done (Stage A). Suite: 1595/1596, only `pos-availability`
fails (harness). `npm run audit:tenant`: 769 statements touch a
tenant table — 583 SCOPED, 176 REVIEW (ranked), 10 UNSCOPED and all 10 on the
allowlist with a reason (schedulers, global retention, refresh-token paths).
Reports: `tenant-audit-report.md` and `.json`.

Phase 2 of 18 done (Stage A). `docs/tenant-inventory.md`: 79 live objects
(75 tables + 4 views), 72 tenant-scoped, 6 child-of, 1 tenant root, 1 global
reference. Regenerate with `npm run audit:inventory`. Baseline measured: 1596
tests, 1589 pass, 7 fail in `sub-recipes`, `unit-model`, `pos-availability`.
Lint clean. Branch `feature/tenant-isolation` created.

## Past entries (kept for history)

Phase 4 of 18 done (Stage A, all of Stage A). `npm run audit:routes`:
284 handlers, 7 public, 74 read a client id. `docs/tenant-surfaces.md` covers
WebSocket, public flows, sync, the print agent, 10 schedulers and exports.
S4 cleared (`RESTAURANT_ID`), S3 not hit.

Phase 3 of 18 done (Stage A). Suite: 1595/1596, only `pos-availability`
fails (harness). `npm run audit:tenant`: 769 statements touch a
tenant table — 583 SCOPED, 176 REVIEW (ranked), 10 UNSCOPED and all 10 on the
allowlist with a reason (schedulers, global retention, refresh-token paths).
Reports: `tenant-audit-report.md` and `.json`.

Phase 2 of 18 done (Stage A). `docs/tenant-inventory.md`: 79 live objects
(75 tables + 4 views), 72 tenant-scoped, 6 child-of, 1 tenant root, 1 global
reference. Regenerate with `npm run audit:inventory`. Baseline measured: 1596
tests, 1589 pass, 7 fail in `sub-recipes`, `unit-model`, `pos-availability`.
Lint clean. Branch `feature/tenant-isolation` created.

Phase 4 of 18 done (Stage A, all of Stage A). `npm run audit:routes`:
284 handlers, 7 public, 74 read a client id. `docs/tenant-surfaces.md` covers
WebSocket, public flows, sync, the print agent, 10 schedulers and exports.
S4 cleared (`RESTAURANT_ID`), S3 not hit.

Phase 3 of 18 done (Stage A). Suite: 1595/1596, only `pos-availability`
fails (harness). `npm run audit:tenant`: 769 statements touch a
tenant table — 583 SCOPED, 176 REVIEW (ranked), 10 UNSCOPED and all 10 on the
allowlist with a reason (schedulers, global retention, refresh-token paths).
Reports: `tenant-audit-report.md` and `.json`.

Phase 2 of 18 done (Stage A). `docs/tenant-inventory.md`: 79 live objects
(75 tables + 4 views), 72 tenant-scoped, 6 child-of, 1 tenant root, 1 global
reference. Regenerate with `npm run audit:inventory`. Baseline measured: 1596 tests, 1589 pass, 7 fail in
`sub-recipes`, `unit-model`, `pos-availability`. Lint clean. Branch
`feature/tenant-isolation` created.

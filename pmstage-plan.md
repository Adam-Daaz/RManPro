# RMan — Performance Maintenance Stages

Plan for applying all suggestions from the code review. Each stage is independent and can be shipped separately. Follow the suggested order: Phase 1 → Phase 2 → Phase 3 → Phase 4.

## pmstage 1 — Ledger Pagination Metadata Fix ✅ DONE
**Problem:** `total_count` and `opening_balance` are derived from the first returned row and are wrong on empty pages.

**Files to change:**
- `backend/src/controllers/reports.js` — `ledger()` function

**Changes:**
- Compute `total_count` from the CTE `COUNT(*) OVER ()` already present (it's correct), but ensure `opening_balance` is computed from **all** prior entries, not just the first row of the page.
- The `prior_balance` window sum is already computed correctly in the query. Use it as the starting balance for the page: `openingBalance = result.rows.length ? Number(result.rows[0].prior_balance || 0) : 0` continues correctly because `prior_balance` sums all entries before this page.
- Add a test case for empty page (`limit=0` or offset beyond data) to verify `total_count=0`, `opening_balance=0`, `has_more=false`.

**Success criteria:**
- Empty page returns `total_count: 0`, `opening_balance: 0`, `has_more: false`.
- Single-entry page balance continues from prior page's final balance.
- All pages together produce a cumulative balance matching `SUM(amount)` over the full range.

## pmstage 2 — Ledger CSV Download Auth ✅ DONE
**Problem:** Ledger download uses `window.location.href` without Authorization header → 401 Unauthorized.

**Files to change:**
- `frontend/js/dashboard.js` — ledger download handler (last section of file)
- `frontend/js/audit.js` — pattern to follow (already uses fetch + blob + auth headers)

**Changes:**
Replace the `window.location.href` download with a fetch-based download that includes auth headers, following the same pattern as `audit.js` export button:
```js
// Instead of: window.location.href = `/api/reports/export?report=ledger&...`
// Use:
const params = new URLSearchParams({ report: "ledger", format: "csv", period });
if (branchId) params.set("branch_id", branchId);
const res = await fetch(`/api/reports/export?${params.toString()}`, {
  headers: authHeaders()
});
if (handleUnauthorized(res)) return;
if (!res.ok) return UI.showMsg("msg", t("ledger_export_fail"), true);
const blob = await res.blob();
const url = URL.createObjectURL(blob);
const link = document.createElement("a");
link.href = url;
link.download = "ledger-export.csv";
document.body.appendChild(link);
link.click();
URL.revokeObjectURL(url);
```

**Success criteria:**
- Manager/admin can download ledger CSV while authenticated.
- Unauthenticated access returns 401 and redirects to login.
- Download works with period and branch filters.

## pmstage 3 — Backend DRY & Timezone Consistency ✅ DONE
**Problem:** Timezone handling is duplicated across report functions; some queries hard‑code `Asia/Riyadh` while others rely on `reportRange()`.

**Files to change:**
- `backend/src/controllers/reports.js` — consolidate timezone logic.

**Changes:**
- The `reportRange()`, `todayInZone()`, `periodRange()` helpers are already centralized. Ensure **every** report endpoint uses `reportRange(req)` for `from/to` and the `AT TIME ZONE 'Asia/Riyadh'` conversion.
- Audit the following endpoints to confirm they use the helpers: `kpis`, `sales`, `topItems`, `paymentBreakdown`, `hourly`, `orderTypes`, `reconciliation`, `menuEngineering`, `kitchenPerformance`, `ledger`.
- If any endpoint constructs its own date range, refactor to use `reportRange()`.

**Success criteria:**
- No report endpoint computes `from`/`to` independently.
- All date filters use `AT TIME ZONE 'Asia/Riyadh'` consistently.
- A single change to `REPORT_TIME_ZONE` propagates to all reports.

## pmstage 4 — Frontend i18n & Modularity ✅ DONE
**Problem:** i18n keys are scattered; some strings missing in Arabic dictionary; report sections lack keys.

**Files to change:**
- `frontend/js/i18n.js` — add missing keys for new report sections.
- `frontend/js/dashboard.js` — use `t()` for all UI strings in report sections.

**Changes:**
Add these i18n keys (Arabic/English) for ledger and kitchen-performance sections:
- `ledger_heading`, `ledger_help`, `ledger_download`, `ledger_date`, `ledger_type`, `ledger_ref`, `ledger_method`, `ledger_amount`, `ledger_balance`, `ledger_no_data`
- `kitchen_perf_heading`, `kitchen_perf_help`, `kp_item`, `kp_station`, `kp_orders`, `kp_avg_prep`, `kp_compliance`, `kp_no_data`
- `report_range`, `no_sales`, `no_payments`, `quad_star`, `quad_plowhorse`, `quad_puzzle`, `quad_dog`, `rec_keep`, `rec_raise`, `rec_promote`, `rec_remove`
- Any missing keys referenced in `dashboard.js` report rendering (top items, payment breakdown, menu engineering quadrants, SLA labels, kitchen performance table headers).

Also modularize the report loading in `dashboard.js`:
- Extract each report fetch into its own async function (`loadKpis()`, `loadTopItems()`, etc.).
- Each function calls `loadReports()` on i18n change via `window.RManI18n.onChange`.

**Success criteria:**
- All report UI strings appear in both Arabic and English.
- Switching language re-renders report sections without manual refresh.
- Report loading functions are isolated and testable.

## pmstage 5 — Test Coverage & Edge Cases ✅ DONE
**Problem:** New report endpoints and CSV exports lack edge‑case tests.

**Files to change:**
- `backend/tests/ledger.test.js` — add empty-page and multi-page balance tests.
- `backend/tests/kitchen-performance.test.js` — add CSV export test (already present) and branch‑filter test (already present).
- Add tests for: ledger with no entries, ledger pagination beyond data, kitchen-performance with no orders, export of kitchen-performance CSV.

**Success criteria:**
- All new endpoints have at least one happy‑path test and one edge‑case test.
- `npm test` passes with 100% of new tests green.

## pmstage 6 — Optional: Frontend Download Refinement ✅ DONE
**Problem:** No unified download handler; each report uses a different pattern.

**Files to change:**
- `frontend/js/dashboard.js` — add a reusable `downloadCsv(report, params)` function.
- `frontend/js/audit.js` — already has the pattern; can share.

**Changes:**
Create a small helper in `dashboard.js`:
```js
async function downloadCsv(report, params = {}) {
  const url = new URL(`/api/reports/export`, location.origin);
  url.searchParams.set("report", report);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const res = await fetch(url, { headers: authHeaders() });
  if (handleUnauthorized(res)) return;
  if (!res.ok) return UI.showMsg("msg", t("ledger_export_fail"), true);
  const blob = await res.blob();
  const urlObj = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = urlObj;
  link.download = `${report}-${Date.now()}.csv`;
  document.body.appendChild(link);
  link.click();
  URL.revokeObjectURL(urlObj);
}
```
Then replace the inline download handlers with `downloadCsv("ledger")` and `downloadCsv("kitchen-performance")`.

**Success criteria:**
- All report CSV downloads go through the same helper.
- No duplicate fetch logic across the codebase.

---

## Suggested Order
`pmstage 1` → `pmstage 2` → `pmstage 3` → `pmstage 4` → `pmstage 5` → `pmstage 6`

Each stage is a small, verified change. Deploy after each stage if desired, or batch all stages and deploy once.

## Deployment Note
After all stages are complete, merge `beam → main` and deploy to Coolify. Version will increment from `0.777.97` to `0.777.98` per the version rule.
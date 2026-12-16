# RMan — pmfustage Plan (Suggestions 5–10)

Plan for the follow-up features chosen after pmstage 1-6. Each stage is independent and can be shipped separately. Follow the suggested order: pmfustage 1 → 2 → 3 → 4 → 5 → 6.

## pmfustage 1 — Authenticated Export for All Report Types in the UI ✅ DONE
**Problem:** Only the ledger has a download button in the dashboard. Other reports (sales, top-items, kitchen-performance, etc.) have no CSV download in the UI, so managers must call the API by hand.

**Files to change:**
- `frontend/dashboard.html` — add download buttons next to each report section.
- `frontend/js/dashboard.js` — wire buttons to `downloadCsv(report, params)`.

**Changes:**
- Add a "Download CSV" button to sales, top-items, payment-breakdown, menu-engineering, SLA, and kitchen-performance sections.
- Each button calls `downloadCsv("<report>", { period, branch_id })` using the shared helpers from pmstage 6.
- Disable the button while a download is in flight; show a spinner.

**Success criteria:**
- Every report section has a working CSV download.
- All downloads use the shared `downloadCsv` helper (no duplicated fetch logic).
- Unauthenticated users are redirected to login.

## pmfustage 2 — Ledger Pagination in the Dashboard ✅ DONE
**Problem:** The ledger preview shows only the first 20 entries. Accountants cannot review the full ledger in the UI.

**Files to change:**
- `frontend/js/dashboard.js` — `loadLedgerPreview()` and new pagination controls.
- `frontend/dashboard.html` — pagination buttons (prev/next) and total count label.

**Changes:**
- Add `offset`/`limit` state for the ledger preview.
- Render prev/next buttons and "showing X of Y" label using `total_count` from the API.
- Keep `opening_balance` continuity when paging (already supported by the backend).

**Success criteria:**
- User can page through all ledger entries.
- Balance column stays continuous across pages.
- Total count and page indicator are visible.

## pmfustage 3 — Branch-Scoped Kitchen Performance Drill-Down ✅ DONE
**Problem:** Kitchen performance shows a flat list per period. Managers cannot spot a station that is getting slower over time.

**Files to change:**
- `backend/src/controllers/reports.js` — add a daily series to kitchen-performance (or a new endpoint).
- `frontend/js/dashboard.js` — render a small trend chart per station.
- `frontend/dashboard.html` — chart container.

**Changes:**
- Add `from`/`to` support to kitchen-performance (already partially there) and return a daily breakdown of avg prep time per station.
- Render a line chart (use an existing chart library if present, else SVG) showing avg prep seconds by day for the selected station.

**Success criteria:**
- Manager can pick a station and see its prep-time trend over the selected period.
- Empty periods show an empty state, not an error.

## pmfustage 4 — Audit Log Pagination + Search ✅ DONE
**Problem:** The audit page loads with a fixed limit. Large restaurants cannot search or page through history.

**Files to change:**
- `backend/src/controllers/audit.js` — add cursor/offset pagination and full-text search on `details`.
- `frontend/js/audit.js` — pagination controls and search box.
- `frontend/audit.html` — search input and pagination.

**Changes:**
- Add `q`, `limit`, `offset` query params to the audit list endpoint.
- Search matches `action`, `entity_type`, and `details` (case-insensitive).
- Render prev/next and a result count in the UI.

**Success criteria:**
- Searching filters the list; empty results show an empty state.
- Pagination works without losing the search term.

## pmfustage 5 — Offline Queue Retry Backoff ✅ DONE
**Problem:** The sync client retries failed sales on a fixed schedule. Under load this hammers the server and gives cashiers no control.

**Files to change:**
- `frontend/js/sync-client.js` (or equivalent) — retry logic.
- `frontend/pos.html` / relevant UI — "retry all" button and status.

**Changes:**
- Add exponential backoff (e.g., 1s, 2s, 4s, ... capped at 60s) for failed syncs.
- Add a manual "retry all pending" button that resets backoff.
- Show pending count and last error in the UI.

**Success criteria:**
- Failed syncs no longer retry every second.
- Cashier can manually retry all pending sales.
- Pending count is visible.

## pmfustage 6 — Scheduled Report Email Templates ✅ DONE
**Problem:** Email schedules send a raw CSV attachment. Managers on mobile cannot read it without downloading.

**Files to change:**
- `backend/src/controllers/email-schedules.js` — `runSchedule()` and `fetchReportData()`.
- `backend/src/services/email.js` — HTML body support (if missing).

**Changes:**
- Build a short HTML summary (totals + top 5 items) and include it in the email body.
- Keep the CSV attachment.
- Add a plain-text fallback.

**Success criteria:**
- Scheduled emails arrive with a readable HTML summary.
- CSV attachment still present and correct.
- Plain-text clients still render the email.

---

## Suggested Order
`pmfustage 1` → `pmfustage 2` → `pmfustage 3` → `pmfustage 4` → `pmfustage 5` → `pmfustage 6`

Each stage is a small, verified change. Deploy after each stage if desired, or batch all stages and deploy once.

## Deployment Note
After all stages are complete, merge `beam → main` and deploy to Coolify. Version will increment per the version rule.
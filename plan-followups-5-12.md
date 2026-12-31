# Plan — RMan follow-ups 5–12 (simplified)

Plan only. No code, no commit, no push yet. Awaiting approval per stage.

Branch: `fix/forms-and-reservation-followups` → `origin/beam` (and `origin/fix/forms-and-reservation-followups`).
Current version: `0.987.12`.

## Standing rules (every stage)

- One stage = one commit + push to both branches (no force push).
- Code + tests + lint + version bump + changelog (Arabic + English) in `frontend/js/nav.js` + worklog/progress entries.
- New i18n keys need Arabic, English and Urdu.
- Server-side checks, not UI-only. Fix causes; do not weaken tests.

## What I cut (and why)

- Item 5: dropped automatic stale-price conflict detection and duplicate-payment guards beyond the existing idempotency key. Keep replay visibility and retry/discard only. Reason: deep conflict resolution is high risk for low daily value; the queue already dedups by `client_uuid`.
- Item 7: apply form-rules only to admin data-entry pages (inventory, materials). Skip POS, KDS, login, self-order, signup — they have special flows. Reason: forcing one pattern on special pages adds risk with little gain.
- Item 9: lazy-load only the two heaviest pages (`reports.html`, `inventory.html`). Skip shifts, customers, suppliers, budgets. Reason: the gain on small pages is marginal.
- Item 10: drop slow-query alerting and the monitoring UI. Keep a single threshold log line to the server console plus the existing error tracking. Reason: alerting adds overhead and a new alert kind for rare cases.
- Item 12: drop schedule-coverage and labor-cost-vs-budget. Keep attendance CSV export only. Reason: scheduling is a growth feature; full planning is a separate project.

## Proposed order (cleaner)

A (quick wins, low risk): 8 → 6 → 7 → 9
B (data value): 11 → 5
C (optional, low urgency): 10 → 12

Do A first; B second; C only if time remains.

---

## Stage A1 — Close i18n gaps (item 8)

Goal: no mixed-language strings on any page.

Approach: audit frontend JS/HTML for English literals shown in Arabic mode; convert to `t()` keys with Arabic, English and Urdu. Update tests.

Files: `frontend/js/*.js`, `frontend/js/i18n.js`, tests.

Risks: low. Success: Arabic UI shows Arabic only; Urdu entries exist for new keys.

---

## Stage A2 — Mobile layout fixes (item 6)

Goal: usable on a phone.

Approach: audit at 390px (light + dark). Fix overflow, fixed buttons covering text, touch targets under 44px, cramped rows. Wrap large tables in `.table-scroll`.

Files: `frontend/css/app.css`, `frontend/*.html`.

Risks: low. Success: no overlap or horizontal scroll on audited pages at 390px.

---

## Stage A3 — Form-rules on admin data-entry pages (item 7, scoped)

Goal: consistent validation, Enter/Esc, dirty guard, submit lock on inventory and materials.

Approach: add `form-rules.js` to `inventory.html` and `materials.html`; mark forms with `data-panel-form` where a side panel fits.

Files: `frontend/inventory.html`, `frontend/materials.html`, `frontend/js/form-rules.js`.

Risks: low. Success: both pages share the same validation and lock behavior.

---

## Stage A4 — Lazy-load heavy report pages (item 9, scoped)

Goal: faster opens on weak networks for the two heaviest pages.

Approach: extract the lazy-load pattern from `dashboard.js` into `admin-common.js`; apply to `reports.html` and `inventory.html`.

Files: `frontend/js/admin-common.js`, `frontend/js/dashboard.js`, `frontend/reports.html`, `frontend/inventory.html`.

Risks: medium. Success: first-open request count drops; sections load on demand.

---

## Stage B1 — Inventory forecasting polish (item 11)

Goal: show predicted usage and reorder help without new backend risk.

Approach: base forecast on recipe-based consumption and recent sales velocity; show days remaining, suggested qty, supplier; one-click draft PO reuses existing reorder run; keep 24h idempotency.

Files: `backend/src/controllers/inventory.js`, `frontend/js/inventory.js`, `frontend/js/i18n.js`, tests.

Risks: medium. Success: inventory view shows days remaining and suggested qty; reorder run stays idempotent.

---

## Stage B2 — Offline replay visibility (item 5, simplified)

Goal: cashier sees what happened when queued sales sync.

Approach: keep idempotency by `client_uuid`; add progress indicator, per-entry status, and a summary toast on sync. Keep retry/discard for failed entries (already present).

Files: `frontend/js/pos.js`, `frontend/js/offline-queue.js`, `frontend/js/i18n.js`.

Risks: low-medium. Success: sync shows per-entry result; failed entries remain retryable.

---

## Stage C1 — Lightweight slow-query log (item 10, simplified)

Goal: spot slow queries without new alerting.

Approach: wrap `pool.query` to log queries over an env threshold to the server console. Keep existing error tracking.

Files: `backend/src/db/pool.js`.

Risks: low. Success: slow queries appear in logs with duration.

---

## Stage C2 — Attendance CSV export (item 12, simplified)

Goal: managers can export attendance for a period.

Approach: add an attendance endpoint (days present, hours, by staff/branch/period) and a CSV download button.

Files: `backend/src/controllers/staff.js`, `backend/src/controllers/reports.js`, frontend staff view, `frontend/js/i18n.js`, tests.

Risks: medium. Success: CSV export works for a chosen period.

---

## Notes

- Items 1–4 (ZATCA real submission, real printer test, WebSocket scaling, production restore drill) remain deferred.
- The uncommitted `frontend/js/kds.js` refactor is local and separate from this plan.
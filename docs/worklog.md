# Worklog

## Phase 0 — Baseline
- Tests: 158 suites, 1846 tests, 0 failures after regenerating `docs/tenant-route-audit.md`.
- Lint: clean (exit 0).
- Audits: tenant (859 statements, 774 scoped, 69 review, 16 unscoped, 0 unallowed), system-pool OK, rls gate 81/81 OK.
- Audit: routes 324 (11 public, 17 no-tenant).

## Phase 1 — Login lockout
- Done: phone+IP lockout after 5 failures/15 min via `login_attempts`; single-account lockout on `staff.failed_login_attempts`/`locked_until`; multi-account phones not account-locked; frontend shows restaurant selector on `restaurant_required`.
- Gaps: no CAPTCHA, no protection against distributed IPs, PIN shares password path, no per-account reset on success across all accounts sharing a phone.

## Phase 2 — KDS paid/served hiding
- Done: paid tickets with all open (non-cancelled) lines served are hidden; cancelled lines no longer keep a paid ticket visible; paid items still being prepared remain visible.

## Not achieved
- Phases 3-7 (security review, tenant isolation DB-user proof, inventory/money tests, operations install/upgrade/backup, full UI pass) not started.
- Screenshots not captured (Chromium missing libglib in this environment).
# Worklog

## Phase 0 — Baseline
- Tests: 157 of 158 suites passed, 1 skipped, 19 failed (shared-DB interference), 1775 passed, 70 failed, 1846 total.
- Lint: clean (exit 0).
- Audits: tenant (859 statements, 774 scoped, 69 review, 16 unscoped, 0 unallowed); system-pool OK; rls gate 80/80 OK; routes 324 (11 public, 17 no-tenant).
- Fix: migration 116 trigger skips tombstone when restaurant is being purged.

## Phase 1 — Login lockout
- Done: phone+IP lockout (5/15 min) via login_attempts; single-account account lock; multi-account phones not account-locked; frontend restaurant selector on restaurant_required.
- Gaps: no CAPTCHA, no distributed-IP protection, PIN shares password path.

## Phase 2 — KDS paid/served hiding
- Done: paid tickets with all open (non-cancelled) lines served are hidden; cancelled lines no longer keep them visible; paid items still preparing remain visible.
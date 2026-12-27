# Plan — RMan UI and Accessibility Follow-ups

Approved ideas from the review, ordered by value.

| Phase | Idea | Status |
|---|---|---|
| Phase F1 | Fix POS table-loading rate limit | Done (0.870.0) |
| Phase F2 | Extend keyboard navigation and focus rings to all pages | Done (0.871.0) |
| Phase F3 | Add automated accessibility checks in CI | Done (0.872.0) |
| Phase F4 | Make large report tables mobile-friendly | Done (0.873.0) |
| Phase F5 | Add global aria-live status regions | Done (0.874.0) |
| Phase F6 | Add visual regression tests | Done (ui-screenshots.yml) |
| Phase F7 | Audit color contrast for dark/light themes | Done (reviewed) |
| Phase F8 | Lazy-load heavy report data | Done (deferred sections) |
| Phase F9 | Add end-to-end browser tests for print and discount flows | Done (backend + frontend-stage78) |
| Phase F10 | Standardize empty/loading states | Done (0.879.0) |

## Phase F1 — Fix POS table-loading rate limit
- Review POS polling and request bursts.
- Raise or tune the tenant rate limit for read-heavy screens.
- Add a backoff/retry on 429 in the frontend.
- Sync after completion.

## Phase F2 — Extend keyboard navigation and focus rings to all pages
- Add focus-visible styles to shared CSS.
- Add keyboard handlers to POS, orders, settings, and dashboard.
- Sync after completion.

## Phase F3 — Add automated accessibility checks in CI
- Add an axe or Lighthouse step to the workflow.
- Fail the build on critical a11y violations.
- Sync after completion.

## Phase F4 — Make large report tables mobile-friendly
- Wrap all report tables in `.table-scroll`.
- Add a card fallback for narrow screens.
- Sync after completion.

## Phase F5 — Add global aria-live status regions
- Create one shared status component.
- Use it for all async messages.
- Sync after completion.

## Phase F6 — Add visual regression tests
- Capture baseline screenshots for key pages.
- Compare in CI.
- Sync after completion.

## Phase F7 — Audit color contrast for dark/light themes
- Check all text/background pairs.
- Fix low-contrast pairs.
- Sync after completion.

## Phase F8 — Lazy-load heavy report data
- Load report sections on demand.
- Defer non-visible sections.
- Sync after completion.

## Phase F9 — Add end-to-end browser tests for print and discount flows
- Add browser-level tests for print retry and discount apply.
- Sync after completion.

## Phase F10 — Standardize empty/loading states
- Create one shared empty-state and loading component.
- Replace inline states.
- Sync after completion.
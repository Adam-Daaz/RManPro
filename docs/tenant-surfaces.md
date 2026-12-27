# Tenant surfaces beyond a normal route

Phase 4 of `plan-tenant-isolation.md`. Read with `docs/tenant-route-audit.md`,
which has all 284 handlers. This page covers the paths that do not look like a
signed-in `GET /api/...` call.

## Public routes (7)

| Method | Path | Tenant comes from | Verdict |
|---|---|---|---|
| POST | `/api/auth/login` | the email or phone in the body | Cross-tenant by design: it must find a staff row before it knows the tenant. Moves to `systemPool` in Phase 13. Timing and attempt limits already exist (`login_attempts`). |
| POST | `/api/auth/refresh` | the refresh token hash | Cross-tenant by design. The token proves the session. Moves to `systemPool` in Phase 13. |
| GET | `/api/demo/status` | nothing | Returns whether the demo account exists. No tenant data. |
| GET | `/api/menu/public` | `table_id` (resolved to its tenant) or `restaurant_id` | Public menu by design. Returns categories and items with price only, and a table number. No cost, margin or staff data. |
| POST | `/api/orders/public` | `table_id`, else `restaurant_id` in the body | Public self-order by design. Every menu item is checked against that tenant, and the price is read from the menu, never from the body. A table id wins over a body id. |
| GET | `/api/orders/public/:id` | the order id (UUID) | Capability link. Returns `id, status, payment_status, order_type, created_at` only. A UUID is not guessable. Test in Stage B that a foreign order id returns its status but nothing more, and that the response has no tenant id. |
| POST | `/api/aggregators/:provider/orders` | `x-api-key`, hashed and matched to `aggregator_channels` | Partner intake. The tenant comes from the channel row, never from the body. A disabled channel is rejected. |

## WebSocket

`src/ws/server.js`:

- The token is verified with `jwtSecret` before a socket is kept. A bad token is closed with 4401.
- The room is always `restaurant:<user.restaurant_id>` from the verified token.
- There is no client message that names a room, so a client cannot join another tenant's room.
- `tests/ws-auth.test.js` is the base test. Phase 9 adds the two-tenant case: B's token must not receive A's event.

Verdict: safe today. Keep it that way: a future "subscribe" message must not accept a room name.

## Sync (offline clients)

`controllers/sync.js`:

- Pull (`GET /api/sync/catalog`): every query starts `WHERE restaurant_id = $1` with `req.restaurant_id`.
- Push (`POST /api/sync/orders`): `restaurant_id` is read from `req.restaurant_id`; the body is validated by a Zod schema that has no tenant field. A repeated `batch_id` is answered from `sync_batches (restaurant_id, batch_id)`.
- The per-order work reuses the normal create path, so a body `restaurant_id` cannot change the tenant.

Verdict: scoped. Phase 5 adds a test that a body `restaurant_id` is ignored.

## Print agent

`print-agent/worker-core.js` polls `print_jobs` directly with its own database
connection. It accepts `options.restaurantId`, and `worker.js` fills it from
`process.env.RESTAURANT_ID` (line 41).

- With `RESTAURANT_ID` set, the agent reads one tenant (the normal deployment).
- With it unset, the agent reads every tenant's jobs.

**S4 is cleared:** the agent can be scoped by configuration. Phase 13 documents
`RESTAURANT_ID` as required on a shared database (see `print-agent/README.md`)
and keeps the global mode only for a database that serves one restaurant.

## Schedulers (10 timers in `index.js`)

| Timer | Cross-tenant part | Plan |
|---|---|---|
| Failed-print alert | updates failed `print_jobs` across tenants | allowlisted UNSCOPED; `systemPool` in Phase 13 |
| Email schedules | finds due schedules across tenants | allowlisted UNSCOPED; `systemPool` |
| Overdue kitchen mail | reads overdue orders across tenants | review entry; `systemPool` for the sweep |
| Daily summary | lists restaurants, then reports per tenant | allowlisted UNSCOPED at most; `systemPool` for the list |
| Error-log prune | deletes old rows across tenants | allowlisted UNSCOPED; `systemPool` |
| ZATCA retry | reads rejected submissions across tenants | UNSCOPED (allowlisted, `invoices.js:541`); `systemPool` |
| Manager alerts | lists restaurants, then sweeps per tenant | allowlisted UNSCOPED for the list; per-tenant work stays scoped |
| Reservation no-show sweep | marks late bookings across tenants | `systemPool` for the candidate list |
| Aggregator status push | reads pending pushes across tenants | `systemPool` for the pending list, then scoped per row |
| Expiry and waste sweep | lists restaurants (`runExpirySweep`) | allowlisted UNSCOPED; `systemPool` for the list |

Verdict: no scheduler accepts input from a request, so the tenant cannot be
chosen by a client. Each one must still use `systemPool` for its cross-tenant
list query in Phase 13 and the normal pool for the per-tenant work after that.

## Exports

| Export | Where | Verdict |
|---|---|---|
| Audit CSV | `controllers/audit.js:129` | built from the same scoped query as the screen; Phase 6 confirms |
| Reports CSV and PDF | `controllers/reports.js:709,739` | same |
| Recipes CSV and PDF | `controllers/recipes.js:1486,1744` | same |
| Materials CSV template | `controllers/inventory.js:3351` | static template, no data |

No export builds its own SQL outside the controller that the audit scans.

## Other guessable keys

- Table QR: a table UUID. The public menu then shows that tenant's menu only.
- Invoice and receipt links: an order UUID behind the signed-in API.
- Aggregator order: `external_order_id` is scoped by `channel_id` first.

## Stop triggers

- **S3** (ambiguous parent for a backfill): not hit. Phase 2 found 6 child tables, each with one owning foreign key.
- **S4** (print agent cannot be scoped): cleared above.

## Per-tenant metrics (phase 5)

- `middleware/tenant-metrics.js` records one sample per request into memory
  (`lib/tenant-metrics.js`), with 12 duration histogram buckets.
- `services/metrics-flusher.js` drains memory every `METRICS_FLUSH_INTERVAL_MS`
  (default 10s) into `tenant_metrics_windows`, one row per tenant per minute,
  with atomic add upserts written through `runWithTenant` (RLS applies).
- `GET /api/internal/metrics?window=15m` flushes first, reads the window from
  the database (platform guard: `x-metrics-secret` or platform operator), and
  returns the same shape as before (`tenants`, `thresholds`, `alerts`) plus
  `window_ms`. Totals survive a restart and add up across instances.
- Alerts (`high_5xx_rate`, `high_p95_ms`, `frequent_429`) are mailed to the
  restaurant owner from settings and to `PLATFORM_OPS_ALERT_EMAIL` (optional
  `PLATFORM_OPS_SMTP_*`). Cooldown is stored in `alert_log`
  (`kind = metrics_<kind>`, `METRICS_ALERT_COOLDOWN_MINUTES`, default 60).
- Retention: `METRICS_RETENTION_DAYS` (default 30). Old windows are deleted by
  the existing `error-log.prune()` sweep, so no new systemPool path is added.

## WebSocket fanout across instances (phase 5)

- `WS_FANOUT=local` (default) keeps single-process delivery.
- `WS_FANOUT=pg` makes `ws/fanout.js` send PostgreSQL `NOTIFY` on channel
  `rman_ws_fanout` after local delivery. Each instance listens with one
  dedicated `pg` Client (`application_name = rman-ws-listener`, not from the
  request pools) and reconnects on error/end (`WS_FANOUT_RECONNECT_MS`).
- Allowed messages: `room_event` for `restaurant:<uuid>` only, and
  `close_tenant` for a UUID (archive closes sockets on every instance with
  4403). Each message carries an instance id, so an instance ignores its own
  notification and does not deliver twice. Payloads over 7500 bytes are local
  only (logged warning).
- Listener failure never blocks local delivery. This listener counts as an
  infrastructure connection, not a tenant query path.

# Tenant lifecycle: archive, retention and purge

An archived restaurant is closed: login, refresh, active tokens, public menu,
public ordering, order status, aggregator intake and WebSocket all answer 403
`tenant_archived`. Archiving closes live sockets at once. Restore reopens
access with the same data.

## Support operations (provision, archive, restore)

- `POST /api/tenants`, `POST /api/tenants/:id/archive` and
  `POST /api/tenants/:id/restore` require a **platform operator** token from
  `POST /api/platform/login`. The old `TENANT_PROVISION_SECRET` header is gone.
- Platform operator sign-in needs **mandatory MFA** (TOTP). A new operator
  gets only a short-lived setup token until MFA enrollment is verified.
- Five wrong passwords lock the operator phone for 15 minutes (HTTP 429).
- Each provision, archive and restore writes an `audit_log` row with the
  operator id (`tenant.provisioned`, `tenant.archived`, `tenant.restored`).
- `POST /api/platform/impersonate` and `GET /api/tenants/:id/export` use the
  same platform operator guard (active operator with MFA enabled). Each writes
  an audit row (`auth.impersonated`, `tenant.exported`).
- First operator:

  ```bash
  OPERATOR_PHONE=05xxxxxxxx OPERATOR_PASSWORD='strong-password-10+' \
    node backend/scripts/create-platform-operator.js
  ```

  The account starts without MFA. First login returns a short-lived setup
  token; enroll TOTP at `POST /api/platform/mfa/enroll` then verify at
  `POST /api/platform/mfa/verify`.
- Disable or re-enable an operator (same phone and password env vars):

  ```bash
  node backend/scripts/create-platform-operator.js --disable
  node backend/scripts/create-platform-operator.js --enable
  ```

## Retention policy

- Default retention after `archived_at`: **90 days**.
- Config: `TENANT_RETENTION_DAYS` (positive integer, default 90).
- A tenant becomes a purge candidate only when it is archived and
  `archived_at` is older than the retention window.
- Active tenants are never purge candidates.

## Purge is disabled for now

- Permanent purge is disabled until a deletion policy is approved.
- Dry run still lists candidates and changes nothing:

  ```bash
  node backend/scripts/purge-archived-tenants.js
  ```

- `--execute` is refused with an error and exit 1, even with `--approved-by`.
- The monthly `tenant-purge-drill` workflow is disabled.
- To re-enable, set `PURGE_ENABLED = true` in
  `backend/scripts/purge-archived-tenants.js` after the policy is approved.

## Notes

- Append-only triggers and foreign keys are bypassed inside the purge
  transaction (`session_replication_role = replica`) because every row of the
  tenant is being removed together.
- Restore (un-archive) is always preferred while the tenant is still inside
  the retention window.
- `GET /api/tenants/:id/export` (platform operator) can be used before a purge
  to hand a copy of the data to the customer.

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

## Who approves a purge

- Only a **platform operator** may request or run a purge.
- A purge needs a named approver: `--approved-by "Name"` on the command line or
  `TENANT_PURGE_APPROVED_BY` in the environment.
- Without an approver the script refuses and exits 1.

## Safe purge procedure

1. Confirm the tenant is archived and the retention window has passed.
2. Dry run first (default): prints the candidates and changes nothing.

   ```bash
   node backend/scripts/purge-archived-tenants.js
   ```

3. Keep a backup before deleting. The script writes one JSON file per tenant
   (`TENANT_BACKUP_DIR`, default `<repo>/backups`) and refuses to delete if the
   backup cannot be written. Copy the file off the server as usual.
4. Run the purge with an approver:

   ```bash
   node backend/scripts/purge-archived-tenants.js --execute --approved-by "Owner Name"
   ```

5. The purge runs in one transaction: all rows with the tenant's
   `restaurant_id`, then the `restaurants` row. It writes one row to
   `tenant_purge_log` (purged restaurant id, name, approver, backup path, row
   counts, time).

## Notes

- Append-only triggers and foreign keys are bypassed inside the purge
  transaction (`session_replication_role = replica`) because every row of the
  tenant is being removed together.
- Restore (un-archive) is always preferred while the tenant is still inside
  the retention window.
- `GET /api/tenants/:id/export` (platform operator) can be used before a purge
  to hand a copy of the data to the customer.

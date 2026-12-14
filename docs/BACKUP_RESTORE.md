# RMan — Backup and Restore Runbook

This runbook covers the database and file backups needed to recover RMan after a
failure. It is runbook-only: no product code changes are involved.

## What to back up

1. PostgreSQL database `restaurant` (schema + data).
2. Uploaded files (menu item images, receipt PDFs if stored on disk).
3. Environment configuration (`.env` values, Coolify secrets) — store in a
   password manager, not in the backup archive.

## Prerequisites

- `pg_dump` / `pg_restore` (PostgreSQL client 16+).
- `DATABASE_URL` pointing at the source database.
- A spare PostgreSQL instance for restore tests.

## Backup

### Database (custom format, compressed)

```sh
pg_dump "$DATABASE_URL" \
  --format=custom \
  --file=rman-$(date +%Y%m%d-%H%M%S).dump \
  --no-owner --no-privileges
```

### Database (plain SQL, for inspection)

```sh
pg_dump "$DATABASE_URL" \
  --file=rman-$(date +%Y%m%d-%H%M%S).sql
```

### Files

Back up the directory that holds uploaded images (configure per deployment;
Coolify persistent volume). Example:

```sh
tar czf rman-files-$(date +%Y%m%d-%H%M%S).tar.gz /data/uploads
```

## Schedule and retention (recommended)

- Daily automated dump at 02:00 local time.
- Keep 7 daily, 4 weekly, 3 monthly snapshots.
- Test restore monthly (see below).

## Restore

### 1. Create a fresh database

```sh
createdb -h <host> -p <port> -U <user> restaurant_restore
```

### 2. Apply schema migrations (optional if restoring a full dump)

A full `pg_dump` already contains schema. If you only need schema, run:

```sh
cd database && DATABASE_URL="postgres://user:pass@host:port/restaurant_restore" ./migrate.sh
```

### 3. Restore the dump

```sh
pg_restore \
  --dbname="postgres://user:pass@host:port/restaurant_restore" \
  --clean --if-exists \
  --no-owner --no-privileges \
  rman-YYYYMMDD-HHMMSS.dump
```

For plain SQL dumps:

```sh
psql "postgres://user:pass@host:port/restaurant_restore" -f rman-YYYYMMDD-HHMMSS.sql
```

### 4. Restore files

```sh
tar xzf rman-files-YYYYMMDD-HHMMSS.tar.gz -C /
```

### 5. Verify

- Run the smoke checks in the checklist below.
- Point the app at the restored database only after verification.

## Restore verification checklist

- [ ] `SELECT count(*) FROM orders;` returns a non-zero, plausible number.
- [ ] `SELECT count(*) FROM inventory_items;` returns a non-zero number.
- [ ] `SELECT count(*) FROM staff;` includes the admin account.
- [ ] Login as admin (`0501111111` / `Admin@1234` in dev) succeeds.
- [ ] `/api/health` returns 200.
- [ ] Inventory page loads and shows items.
- [ ] A sample order can be created and paid.
- [ ] Audit log shows recent entries.

## Restore test (monthly)

Run steps 1-5 against a spare database named `restaurant_restore_test`. Do not
point production at it. Drop it after verification:

```sh
dropdb -h <host> -p <port> -U <user> restaurant_restore_test
```

## Last restore test

- Date: 2026-12-14
- Source: local development database `restaurant` (PostgreSQL 16).
- Steps: `pg_dump --format=custom`, `createdb restaurant_restore_test`,
  `pg_restore --no-owner --no-privileges`, then compare row counts.
- Result: restore finished with no errors. Row counts matched the source:
  orders 0, inventory items 22, staff 146, menu items 177, admin account 1,
  schema migrations 54.
- The spare database was dropped after the check.

## Notes

- Do not store backups in the same volume as the live database.
- Keep at least one off-site copy.
- Migrations are idempotent; re-running `migrate.sh` on a restored DB is safe.
- ZATCA / printer / SMTP secrets are not part of this backup; recreate them
  from the password manager after a restore.

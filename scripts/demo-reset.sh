#!/bin/sh
# ============================================================================
# RMan — demo-reset.sh
# Rebuilds the demo database from scratch: schema + demo seed.
# Refuses to run unless DEMO_MODE=true, because it drops the public schema.
#
#   DEMO_MODE=true DATABASE_URL=postgres://... ./scripts/demo-reset.sh
# ============================================================================
set -eu

if [ "${DEMO_MODE:-}" != "true" ]; then
  echo "ERROR: set DEMO_MODE=true to confirm this is a demo database" >&2
  exit 1
fi
DB_URL="${DATABASE_URL_MIGRATE:-${DATABASE_URL:-}}"
if [ -z "$DB_URL" ]; then
  echo "ERROR: DATABASE_URL_MIGRATE (or DATABASE_URL) is not set" >&2
  exit 1
fi

export DATABASE_URL_MIGRATE="$DB_URL"

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

echo "==> dropping the public schema"
psql "$DB_URL" -v ON_ERROR_STOP=1 -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"

echo "==> applying migrations with the demo seed"
"$SCRIPT_DIR/../database/migrate.sh" --with-seed

echo "==> demo database is ready"

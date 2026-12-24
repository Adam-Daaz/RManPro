#!/bin/sh
# ============================================================================
# RMan — setup.sh
# تهيئة قاعدة محلية من الصفر (§7B — الخطوة 5):
#   ينتظر PostgreSQL، يطبّق 01→12 مع بيانات الـ seed، ويتحقق من 31 جدولًا.
#
#   DATABASE_URL=postgres://user:pass@localhost:5432/restaurant ./setup.sh
#
# القاعدة نفسها تُنشأ من compose (docker-compose.yml في جذر المستودع) أو تثبيت محلي.
# لا تُشغَّل على الإنتاج — هناك migrate.sh فقط (§17.2 — الخطوة 11).
# ============================================================================
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
EXPECTED_TABLES=31

DB_URL="${DATABASE_URL_MIGRATE:-${DATABASE_URL:-}}"
if [ -z "$DB_URL" ]; then
    echo "ERROR: DATABASE_URL_MIGRATE (or DATABASE_URL) is not set" >&2
    echo "       example: DATABASE_URL_MIGRATE=postgres://restaurant_user:local_dev_password@localhost:5432/restaurant" >&2
    exit 1
fi

export DATABASE_URL_MIGRATE="$DB_URL"

psql_run() {
    psql "$DB_URL" -v ON_ERROR_STOP=1 "$@"
}

echo "==> waiting for PostgreSQL"
attempt=0
until psql_run -tA -c "SELECT 1;" >/dev/null 2>&1; do
    attempt=$((attempt + 1))
    if [ "$attempt" -ge 30 ]; then
        echo "ERROR: cannot connect within 30s — is the postgres service up?" >&2
        echo "       cd deployment && docker compose up -d postgres" >&2
        exit 1
    fi
    sleep 1
done

echo "==> applying schema + seed"
"$SCRIPT_DIR/migrate.sh" --with-seed

echo "==> verifying tables"
# schema_migrations جدول إداري لا يُحتسب ضمن جداول التطبيق (31).
tables=$(psql_run -tA -c \
    "SELECT count(*) FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
        AND table_name <> 'schema_migrations';")

if [ "${tables:-0}" -ne "$EXPECTED_TABLES" ]; then
    echo "ERROR: expected $EXPECTED_TABLES application tables, found ${tables:-0}" >&2
    exit 1
fi
echo "    $tables tables ready"

cat <<'EOF'

==> ready
    admin/manager : 0501111111 / 0502222222 — Admin@1234
    cashier/waiter/chef/driver — PIN 123456
    next: cd backend && npm run dev
EOF

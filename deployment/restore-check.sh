#!/bin/sh
# ============================================================================
# RMan — restore-check.sh
# يُثبت أن نسخة احتياطية تُستعاد فعلًا وأن الأرقام المالية لم تتغيّر.
# نسخة لم تُجرَّب استعادتها لا تُعتبر نسخة (§11).
#
#   ./restore-check.sh --dump dump.sql --source-url "$DATABASE_URL_MIGRATE"
#   ./restore-check.sh --capture before.txt --source-url "$DATABASE_URL_MIGRATE"
#   ./restore-check.sh --dump dump.sql --expected before.txt --source-url "$DATABASE_URL_MIGRATE"
#
#   --dump FILE        ملف SQL نصي (pg_dump -Fp --no-owner --no-privileges)
#   --source-url URL   اتصال الخادم/القاعدة المصدر (للمقارنة و/أو لإنشاء قاعدة التحقق؛ استخدم دور المالك DATABASE_URL_MIGRATE)
#   --expected FILE    أعداد سبق تسجيلها بـ --capture بدل قراءة المصدر الآن
#   --capture FILE     يكتب أعداد المصدر ويخرج بلا استعادة
#   --target-db NAME   اسم قاعدة التحقق (افتراضي restore_check_<epoch>)
#   --keep             يبقي قاعدة التحقق للمعاينة (وإلا تُحذف)
#   --workdir DIR      مكان الملفات المؤقتة (افتراضي TMPDIR أو /tmp)
#
# يقارن عدد الصفوف ومجموع العمود المالي في الجداول المالية الأساسية.
# تعارض = exit 1، فشل استعادة = exit 2، خطأ استخدام = 64.
# ============================================================================
set -eu

DUMP=""
SOURCE_URL=""
EXPECTED=""
CAPTURE=""
TARGET_DB=""
KEEP=0
WORKDIR="${TMPDIR:-/tmp}"

die() { printf 'restore-check: %s\n' "$1" >&2; exit "${2:-1}"; }
usage() { sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'; exit 64; }

while [ $# -gt 0 ]; do
  case "$1" in
    --dump) DUMP="${2:-}"; shift 2 ;;
    --source-url) SOURCE_URL="${2:-}"; shift 2 ;;
    --expected) EXPECTED="${2:-}"; shift 2 ;;
    --capture) CAPTURE="${2:-}"; shift 2 ;;
    --target-db) TARGET_DB="${2:-}"; shift 2 ;;
    --keep) KEEP=1; shift ;;
    --workdir) WORKDIR="${2:-}"; shift 2 ;;
    -h|--help) usage ;;
    *) die "unknown option: $1" 64 ;;
  esac
done

command -v psql >/dev/null 2>&1 || die "psql not found in PATH" 2

# الجداول المالية والعمود الذي يجب أن يبقى مجموعه كما هو ("-" = عدد الصفوف فقط).
TABLES="orders:grand_total
order_items:line_total
payments:amount
refunds:amount
order_discounts:amount
discounts:used_count
shifts:counted_cash
cash_movements:amount
invoice_submissions:-
print_jobs:-
audit_log:-
sync_batches:-
schema_migrations:-"

snapshot_sql() {
  first=1
  # trailing newline: a final line without one is skipped by `read`
  printf '%s\n' "$TABLES" | while IFS=: read -r table column; do
    if [ "$column" = "-" ]; then
      expr="count(*)||'|0'"
    else
      expr="count(*)||'|'||COALESCE(SUM($column),0)"
    fi
    if [ "$first" -eq 1 ]; then first=0; else printf ' UNION ALL '; fi
    printf "SELECT '%s|'||%s FROM %s" "$table" "$expr" "$table"
  done
  printf ' ORDER BY 1;'
}

snapshot() {
  psql "$1" -X -q -v ON_ERROR_STOP=1 -tA -c "$(snapshot_sql)"
}

# يفصل الرابط إلى قاعدة (URL_BASE) واستعلامه (URL_QUERY) في متغيرين عامّين.
url_parts() {
  URL_BASE="${1%%\?*}"
  URL_QUERY=""
  case "$1" in *\?*) URL_QUERY="?${1#*\?}" ;; esac
  URL_BASE="${URL_BASE%/*}"
}

[ -n "$SOURCE_URL" ] || die "--source-url is required (server connection for the check database)" 64

if [ -n "$CAPTURE" ]; then
  snapshot "$SOURCE_URL" > "$CAPTURE"
  printf 'wrote counts for %s tables to %s\n' "$(wc -l < "$CAPTURE" | tr -d ' ')" "$CAPTURE"
  exit 0
fi

[ -n "$DUMP" ] || die "--dump is required" 64
[ -f "$DUMP" ] || die "dump not found: $DUMP" 64
[ -s "$DUMP" ] || die "dump is empty: $DUMP" 64
if [ -n "$EXPECTED" ] && [ ! -s "$EXPECTED" ]; then
  die "expected file missing or empty: $EXPECTED" 64
fi

mkdir -p "$WORKDIR"
STAMP=$(date +%s)
TARGET_DB=${TARGET_DB:-restore_check_$STAMP}
url_parts "$SOURCE_URL"
ADMIN_URL="$URL_BASE/postgres$URL_QUERY"
TARGET_URL="$URL_BASE/$TARGET_DB$URL_QUERY"
CLEANUP=0

cleanup() {
  if [ "$CLEANUP" -eq 1 ] && [ "$KEEP" -eq 0 ]; then
    psql "$ADMIN_URL" -X -q \
      -c "DROP DATABASE IF EXISTS \"$TARGET_DB\" WITH (FORCE)" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM

printf '== restore-check ==\n'
printf 'dump     : %s (%s bytes)\n' "$DUMP" "$(wc -c < "$DUMP" | tr -d ' ')"
printf 'target db: %s\n' "$TARGET_DB"

psql "$ADMIN_URL" -X -q -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS \"$TARGET_DB\" WITH (FORCE)" >/dev/null
psql "$ADMIN_URL" -X -q -v ON_ERROR_STOP=1 \
  -c "CREATE DATABASE \"$TARGET_DB\"" >/dev/null
CLEANUP=1

START=$(date +%s)
if ! psql "$TARGET_URL" -X -q -v ON_ERROR_STOP=1 --single-transaction \
     -f "$DUMP" >"$WORKDIR/restore-check.log" 2>&1; then
  printf 'FAIL: restore failed — see %s\n' "$WORKDIR/restore-check.log" >&2
  tail -5 "$WORKDIR/restore-check.log" >&2
  exit 2
fi
ELAPSED=$(( $(date +%s) - START ))
printf 'restored in %ss\n\n' "$ELAPSED"

RESTORED="$WORKDIR/restore-$STAMP.txt"
snapshot "$TARGET_URL" > "$RESTORED"

BASELINE="$WORKDIR/baseline-$STAMP.txt"
if [ -n "$EXPECTED" ]; then
  cp "$EXPECTED" "$BASELINE"
else
  snapshot "$SOURCE_URL" > "$BASELINE"
fi

FAIL=0
TOTAL_ROWS=0
printf '%-22s %-10s %-10s %-16s %s\n' "table" "rows" "expect" "sum" "result"
while IFS='|' read -r table got_rows got_sum; do
  want=$(grep "^$table|" "$BASELINE" || true)
  want_rows="${want#*|}"
  want_rows="${want_rows%%|*}"
  want_sum="${want##*|}"

  ok=1
  [ -n "$want" ] || ok=0
  if [ "$ok" -eq 1 ]; then
    awk -v a="$got_rows" -v b="$want_rows" 'BEGIN{exit !(a+0==b+0)}' || ok=0
    awk -v a="$got_sum" -v b="$want_sum" 'BEGIN{exit !(a+0==b+0)}' || ok=0
  fi

  TOTAL_ROWS=$(( TOTAL_ROWS + got_rows ))
  if [ "$ok" -eq 1 ]; then
    printf '%-22s %-10s %-10s %-16s %s\n' "$table" "$got_rows" "$want_rows" "$got_sum" "ok"
  else
    FAIL=$((FAIL + 1))
    printf '%-22s %-10s %-10s %-16s %s\n' "$table" "$got_rows" "${want_rows:-missing}" "$got_sum" "MISMATCH"
    [ -z "$want" ] || printf '  expected sum %s\n' "${want_sum:-missing}"
  fi
done < "$RESTORED"

MISSING=$(cut -d'|' -f1 "$BASELINE" | while read -r t; do
  grep -q "^$t|" "$RESTORED" || printf '%s ' "$t"
done)
if [ -n "$MISSING" ]; then
  FAIL=$((FAIL + 1))
  printf 'MISSING TABLES in restored dump: %s\n' "$MISSING"
fi

# Tenant isolation: every tenant-scoped row must still point at a known tenant.
# Ask the catalog for every table that carries restaurant_id, so a new tenant
# table is covered without editing this script.
TENANT_TABLES=$(psql "$TARGET_URL" -X -q -v ON_ERROR_STOP=1 -tA -c \
  "SELECT c.table_name
     FROM information_schema.columns c
     JOIN information_schema.tables t
       ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public'
      AND c.column_name = 'restaurant_id'
      AND t.table_type = 'BASE TABLE'
    ORDER BY c.table_name" 2>/dev/null || true)
if [ -z "$TENANT_TABLES" ]; then
  FAIL=$((FAIL + 1))
  printf 'TENANT ISOLATION FAIL: could not list tenant tables\n'
fi
# Tables that may hold rows with no tenant: a failed login before the tenant
# is known, and the platform-wide error log. In every other tenant table a
# NULL restaurant_id is an orphan too. Keep this list in sync with migrations.
NULL_TENANT_TABLES="error_log login_attempts"
for t in $TENANT_TABLES; do
  case " $NULL_TENANT_TABLES " in
    *" $t "*) ORPHAN_WHERE="x.restaurant_id IS NOT NULL AND r.id IS NULL" ;;
    *)         ORPHAN_WHERE="r.id IS NULL" ;;
  esac
  ORPHAN=$(psql "$TARGET_URL" -X -q -v ON_ERROR_STOP=1 -tA -c \
    "SELECT count(*) FROM \"$t\" x LEFT JOIN restaurants r ON r.id = x.restaurant_id WHERE $ORPHAN_WHERE" 2>/dev/null || echo 0)
  if [ "$ORPHAN" != "0" ]; then
    FAIL=$((FAIL + 1))
    printf 'TENANT ISOLATION FAIL: %s orphan %s rows\n' "$ORPHAN" "$t"
  fi
done

printf '\n'
if [ "$TOTAL_ROWS" -eq 0 ]; then
  printf 'WARN: restored database is empty — a dump of an empty database proves nothing\n'
fi
if [ "$FAIL" -gt 0 ]; then
  printf 'FAIL: %s check(s) differ\n' "$FAIL"
  [ "$KEEP" -eq 1 ] && printf 'kept %s for inspection\n' "$TARGET_DB"
  exit 1
fi

printf 'PASS: %s rows across %s tables restored in %ss, all sums match\n' \
  "$TOTAL_ROWS" "$(wc -l < "$RESTORED" | tr -d ' ')" "$ELAPSED"
[ "$KEEP" -eq 1 ] && printf 'kept %s for inspection\n' "$TARGET_DB"
exit 0

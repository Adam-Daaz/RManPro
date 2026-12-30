#!/bin/sh
# ============================================================================
# RMan — migrate.sh
# هجرات idempotent: كل ملف يُطبَّق مرة واحدة وتُسجَّل بصمته في schema_migrations.
# يُشغَّل كـ Pre-deployment Command في Coolify (§7C، §17.2 — الخطوة 8).
#
#   ./migrate.sh              # المخطط فقط (بلا بيانات تجريبية)
#   ./migrate.sh --with-seed  # مع 05_seed.sql (تطوير محلي فقط)
#
# القواعد:
#   * القفل pg_advisory_xact_lock يمنع تشغيلين متوازيين (نشران متتاليان).
#   * كل الهجرات المعلّقة في transaction واحد: فشل واحدة يلغي الكل.
#   * تغيّر بصمة ملف مُطبَّق = خطأ صريح، لا إعادة تطبيق صامتة.
#   * 05_seed.sql لا يُطبَّق إلا بـ --with-seed (لا seed في الإنتاج — §17.2).
# ============================================================================
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
LOCK_KEY=727001

usage() {
    cat <<'USAGE'
usage: migrate.sh [--with-seed]

Environment:
  DATABASE_URL_MIGRATE  owner connection string used for migrations (preferred)
  DATABASE_URL          fallback when DATABASE_URL_MIGRATE is not set
  RMAN_APP_PASSWORD     password for the rman_app role (migration 93)
  RMAN_SYSTEM_PASSWORD  password for the rman_system role (migration 93)

Options:
  --with-seed    apply 05_seed.sql as well (development only)
  -h, --help     show this help
USAGE
}

WITH_SEED=false
for arg in "$@"; do
    case "$arg" in
        --with-seed) WITH_SEED=true ;;
        -h|--help)   usage; exit 0 ;;
        *) echo "ERROR: unknown option '$arg'" >&2; usage >&2; exit 2 ;;
    esac
done

DB_URL="${DATABASE_URL_MIGRATE:-${DATABASE_URL:-}}"
if [ -z "$DB_URL" ]; then
    echo "ERROR: DATABASE_URL_MIGRATE (or DATABASE_URL) is not set" >&2
    exit 1
fi

MIGRATIONS="
01_schema.sql
02_auth_migration.sql
03_staff_migration.sql
04_inventory_migration.sql
05_seed.sql
06_shifts_migration.sql
07_payments_refunds.sql
08_order_status_log.sql
09_invoices_zatca.sql
10_modifiers.sql
11_splits_discounts.sql
12_printing.sql
13_inventory_idempotency.sql
14_modifiers_seed.sql
15_login_lockout.sql
16_cash_movements.sql
17_audit_log.sql
18_sync.sql
19_zatca_csid.sql
20_zatca_production.sql
21_credit_notes.sql
22_branches.sql
23_receipt_deliveries.sql
24_print_retry_backoff.sql
25_discount_tax_allocation.sql
26_backfill_discount_allocation.sql
27_fee_tax.sql
28_order_tax_snapshot.sql
29_print_job_alerts.sql
30_inventory_m10.sql
31_promotions.sql
32_inventory_branch_transfer.sql
33_inventory_transfer_details.sql
34_mfa_devices.sql
35_restaurant_settings.sql
36_email_schedules.sql
37_staff_theme.sql
38_menu_item_cost.sql
39_demo_seed.sql
40_menu_item_cost_unknown.sql
41_ops_followups.sql
42_ops_mail_log.sql
43_yield_pct.sql
44_unit_model.sql
45_waste_rate.sql
46_cost_breakdown.sql
47_view_cost_breakdown.sql
48_loyalty_accrual.sql
49_budgets.sql
50_budgets_null_branch_unique.sql
51_default_branch.sql
52_sub_recipes.sql
53_deduct_sub_recipes_fix.sql
54_unit_cost_conversion.sql
55_error_log.sql
56_inventory_stock.sql
57_order_status_log_source_recall.sql
58_idempotency_order_status.sql
59_order_version.sql
60_order_ticket_lock.sql
61_order_updated_at.sql
62_demo_recovery_seed.sql
63_inventory_lots_fifo.sql
64_inventory_lots_fix.sql
65_raw_materials_model.sql
66_recipes_model.sql
67_pack_size.sql
68_recipes_page.sql
69_recipes_ops.sql
70_production_units.sql
71_item_status.sql
72_log_purge.sql
73_cancel_reasons.sql
74_recall_scope.sql
75_ledger_waste.sql
76_cancel_default_mode.sql
77_cancel_keys_per_item.sql
78_production_unit_warning_minutes.sql
79_checklists.sql
80_prep_time.sql
81_menu_courses.sql
82_daily_expenses.sql
83_reservations_service_requests.sql
85_labor_cost.sql
86_margin_alerts.sql
87_reservation_seating.sql
88_alert_settings.sql
89_suppliers.sql
90_aggregators.sql
91_inventory_stock_restaurant_key.sql
92_inventory_stock_conflict_key.sql
93_tenant_roles.sql
94_tenant_columns.sql
95_rls_batch1.sql
96_rls_batch2.sql
97_rls_batch3.sql
98_rls_batch4.sql
98_reservation_reminders.sql
99_tenant_api_keys.sql
100_tenant_archive.sql
101_tenant_feature_flags.sql
102_platform_operators.sql
103_tenant_purge_log.sql
104_tenant_rate_limits.sql
105_tenant_api_key_lifecycle.sql
106_platform_operator_mfa.sql
107_tenant_metrics_windows.sql
108_menu_item_branch_prices.sql
109_staff_availability.sql
110_staff_email_verification.sql
111_reservation_guest_email.sql
112_subscription_tracking.sql
113_email_verification_throttle.sql
114_verification_mail_alert.sql
115_email_verification_token_hash.sql
116_catalog_tombstones.sql
117_catalog_tombstones_trigger_fix.sql
118_login_attempts_phone_ip_idx.sql
"

psql_run() {
    psql "$DB_URL" -v ON_ERROR_STOP=1 "$@"
}

checksum() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | cut -d' ' -f1
    else
        md5sum "$1" | cut -d' ' -f1
    fi
}

echo "==> ensuring schema_migrations"
psql_run -q -c "CREATE TABLE IF NOT EXISTS schema_migrations (
    filename   TEXT PRIMARY KEY,
    checksum   TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);" >/dev/null

tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT INT TERM

{
    echo "BEGIN;"
    echo "SELECT pg_advisory_xact_lock($LOCK_KEY);"
} > "$tmp"

pending=0
for file in $MIGRATIONS; do
    path="$SCRIPT_DIR/$file"
    if [ ! -f "$path" ]; then
        echo "ERROR: missing migration file $path" >&2
        exit 1
    fi

    sum=$(checksum "$path")
    recorded=$(psql_run -tA -c \
        "SELECT checksum FROM schema_migrations WHERE filename = '$file';")

    if [ -n "$recorded" ]; then
        if [ "$recorded" != "$sum" ]; then
            echo "ERROR: $file changed after being applied (db: $recorded, file: $sum)" >&2
            echo "       create a new migration instead of editing an applied one" >&2
            exit 1
        fi
        echo "    = $file (already applied)"
        continue
    fi

    if { [ "$file" = "05_seed.sql" ] || [ "$file" = "14_modifiers_seed.sql" ] || [ "$file" = "39_demo_seed.sql" ]; } && [ "$WITH_SEED" != "true" ]; then
        echo "    - $file (seed skipped; use --with-seed for development)"
        continue
    fi

    # printf '%s' حتى لا يُفسَّر "\\e" في \echo كحرف ESC.
    printf '%s\n' "\\echo '    + applying $file'" >> "$tmp"
    printf '%s\n' "\\i '$path'" >> "$tmp"
    printf '%s\n' "INSERT INTO schema_migrations (filename, checksum) VALUES ('$file', '$sum');" >> "$tmp"
    pending=$((pending + 1))
done

echo "COMMIT;" >> "$tmp"

if [ "$pending" -eq 0 ]; then
    echo "==> database is up to date (nothing to apply)"
    exit 0
fi

echo "==> applying $pending migration(s) under advisory lock $LOCK_KEY"
psql_run -q -f "$tmp"
echo "==> migrations complete"

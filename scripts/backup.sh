#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is required}"
OUT_DIR="${1:-./backups}"
mkdir -p "$OUT_DIR"
STAMP="$(date +%Y%m%d_%H%M%S)"
pg_dump "$DATABASE_URL" --format=custom --file="$OUT_DIR/rman_$STAMP.dump"
echo "Backup written to $OUT_DIR/rman_$STAMP.dump"
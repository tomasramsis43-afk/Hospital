#!/usr/bin/env bash
# Nightly logical backup with retention. Run from cron on the database host:
#   0 2 * * * /opt/hospital/scripts/backup.sh >> /var/log/hospital-backup.log 2>&1
#
# Required: DATABASE_URL. Optional: BACKUP_DIR (default /var/backups/hospital),
# RETENTION_DAYS (default 30), S3_BUCKET (upload with `aws s3 cp` when present).
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is required}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/hospital}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
FILE="$BACKUP_DIR/hospital-$STAMP.dump"

mkdir -p "$BACKUP_DIR"

# Custom format is compressed and supports selective restore.
pg_dump --format=custom --no-owner --no-privileges --file="$FILE" "$DATABASE_URL"

# A backup you have not verified is a hope, not a backup.
pg_restore --list "$FILE" >/dev/null
sha256sum "$FILE" > "$FILE.sha256"

if [[ -n "${S3_BUCKET:-}" ]] && command -v aws >/dev/null; then
  aws s3 cp "$FILE" "s3://$S3_BUCKET/$(basename "$FILE")"
  aws s3 cp "$FILE.sha256" "s3://$S3_BUCKET/$(basename "$FILE").sha256"
fi

find "$BACKUP_DIR" -name 'hospital-*.dump*' -mtime +"$RETENTION_DAYS" -delete
echo "$(date -u +%FT%TZ) backup ok: $FILE ($(du -h "$FILE" | cut -f1))"

# Restore drill (monthly):
#   pg_restore --clean --if-exists --no-owner -d "$RESTORE_DATABASE_URL" "$FILE"

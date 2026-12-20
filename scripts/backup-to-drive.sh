#!/usr/bin/env bash
# Encrypted database backup to Google Drive, with a full restore test and an e-mail report.
# Run by .github/workflows/db-backup.yml every 5 hours; can also be run by hand.
#
# Each run:
#   1. pg_dump of the whole database (custom format, compressed)
#   2. restore test: the dump is restored into an empty database and the row counts are compared
#   3. encryption with AES-256 (gpg, passphrase from BACKUP_PASSPHRASE)
#   4. the encrypted file is kept in BACKUP_OUT_DIR when set (the workflow saves it as a GitHub Actions artifact)
#      and/or uploaded to Google Drive (rclone remote "gdrive", folder DRIVE_FOLDER) with removal of old copies.
#      Drive is optional: with an empty GDRIVE_TOKEN in the workflow it is skipped; a token Google refuses fails at
#      the start, before the dump. At least one of the two places is required.
#   5. e-mail report, on success and on failure
#
# Required:  BACKUP_DATABASE_URL   read-only role that can read every table (hospital_backup)
#            BACKUP_PASSPHRASE     encryption passphrase: keep a copy of it, a backup cannot be opened without it
#            somewhere to keep the file: BACKUP_OUT_DIR and/or the rclone remote "gdrive" (RCLONE_CONFIG_GDRIVE_*)
# Optional:  BACKUP_OUT_DIR        folder that receives the encrypted file (the workflow uploads it as an artifact)
#            RESTORE_CHECK_URL     empty scratch database for the restore test (skipped when unset)
#            DRIVE_FOLDER          default Hospital-Backups
#            RETENTION_DAYS        default 14
#            MAIL_USERNAME, MAIL_APP_PASSWORD, MAIL_TO   Gmail address, its app password, recipient
#
# The repository is public, so nothing here prints data, counts of patients, or connection details:
# the log only says which step ran. The details go in the e-mail.
#
# Restore (on your own machine):
#   gpg --decrypt hospital-<time>.dump.gpg > hospital.dump        (asks for the passphrase)
#   pg_restore --no-owner --no-privileges -d "<empty database url>" hospital.dump
set -Eeuo pipefail

: "${BACKUP_DATABASE_URL:?BACKUP_DATABASE_URL is required}"
: "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE is required}"
DRIVE_FOLDER="${DRIVE_FOLDER:-Hospital-Backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"

STAMP="$(date -u +%Y-%m-%d_%H%MZ)"
NAME="hospital-$STAMP.dump"
WORK="$(mktemp -d)"
STEP="start"
REPORT=""
trap 'rm -rf "$WORK"' EXIT

log() { echo "$(date -u +%H:%M:%S) $*"; }

send_mail() { # subject, body
  if [[ -z "${MAIL_USERNAME:-}" || -z "${MAIL_APP_PASSWORD:-}" || -z "${MAIL_TO:-}" ]]; then
    log "e-mail not configured, skipped"; return 0
  fi
  local subject_b64 msg
  subject_b64="$(printf '%s' "$1" | base64 -w0)"
  msg="$WORK/mail.txt"
  {
    printf 'From: Hospital Backup <%s>\r\n' "$MAIL_USERNAME"
    printf 'To: %s\r\n' "$MAIL_TO"
    printf 'Subject: =?UTF-8?B?%s?=\r\n' "$subject_b64"
    printf 'MIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n'
    printf '%s\r\n' "$2"
  } > "$msg"
  # Credentials go through a netrc file, never the command line (which other processes can see).
  printf 'machine smtp.gmail.com login %s password %s\n' "$MAIL_USERNAME" "$MAIL_APP_PASSWORD" > "$WORK/netrc"
  chmod 600 "$WORK/netrc"
  if curl -sS --fail --ssl-reqd --url 'smtps://smtp.gmail.com:465' --netrc-file "$WORK/netrc" \
       --mail-from "$MAIL_USERNAME" --mail-rcpt "$MAIL_TO" --upload-file "$msg" >/dev/null; then
    log "e-mail sent"
  else
    log "e-mail could not be sent"
  fi
}

on_error() {
  local code=$?
  trap - ERR
  log "FAILED at step: $STEP"
  send_mail "❌ فشل النسخ الاحتياطي — $STAMP" "فشلت النسخة الاحتياطية لقاعدة بيانات المستشفى.
Backup FAILED.

الوقت / Time (UTC): $STAMP
الخطوة / Step: $STEP

${REPORT}
افتح GitHub → Actions → Database backup لمعرفة السبب.
آخر نسخة ناجحة ما زالت محفوظة: GitHub → Actions → Database backup (Artifacts)، أو Google Drive مجلد $DRIVE_FOLDER."
  exit "$code"
}
trap on_error ERR

STEP="drive check"
# Check the Google Drive permission before the dump, so a revoked token fails in seconds with a clear message
# instead of after the whole dump and restore test. In the workflow the token comes from the GDRIVE_TOKEN secret;
# an empty secret means Drive is not set up and is skipped (the file is still kept as an artifact). An empty
# GDRIVE_TOKEN is what made every upload fail from 13 Dec 2026, when Drive was the only place a backup could go.
DRIVE_FIX="جدّد إذن Google Drive: نفّذ  rclone authorize \"drive\" \"eyJzY29wZSI6ImRyaXZlLmZpbGUifQ\"
وضع السطر الذي يبدأ بـ {\"access_token\": كاملاً في GitHub → Settings → Secrets and variables → Actions → GDRIVE_TOKEN.
الخطوات كاملة في docs/BACKUP.md، القسم 3.
Renew the Drive permission and save it as the GDRIVE_TOKEN secret (docs/BACKUP.md, section 3)."
DRIVE="on"
if [[ -n "${RCLONE_CONFIG_GDRIVE_TYPE:-}" && -z "${RCLONE_CONFIG_GDRIVE_TOKEN:-}" ]]; then
  DRIVE="off"
  log "google drive not configured, skipped"
elif ! rclone lsf --max-depth 1 "gdrive:" >/dev/null; then
  REPORT="Google Drive رفض الإذن (منتهي أو مسحوب) / Google Drive refused the saved permission.
$DRIVE_FIX
"
  false
else
  log "drive ok"
fi
if [[ "$DRIVE" == "off" && -z "${BACKUP_OUT_DIR:-}" ]]; then
  REPORT="لا يوجد مكان لحفظ النسخة: Google Drive غير مضبوط و BACKUP_OUT_DIR غير محدد / nowhere to keep the backup.
$DRIVE_FIX
"
  false
fi

# Row counts of every table, one "table count" line each.
COUNT_SQL="SELECT c.relname, (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p');"

STEP="role check"
# With a branch set (for example ALTER ROLE ... SET app.branch_id), the branch policies would hide other
# branches' rows from both the dump and the counts, and the restore test could not notice. Refuse instead.
CTX="$(psql "$BACKUP_DATABASE_URL" -X -Atq -v ON_ERROR_STOP=1 -c \
  "SELECT coalesce(current_setting('app.branch_id', true), '') || '|' || coalesce(current_setting('app.roles', true), '') || '|' || (SELECT rolbypassrls::text FROM pg_roles WHERE rolname = current_user)")"
if [[ "${CTX%%|*}" != "" ]]; then
  REPORT="حساب النسخ الاحتياطي مضبوط على فرع، فالنسخة لن تكون كاملة / the backup role has a branch set"
  false
fi

STEP="dump"
log "dumping database"
# The dump and the row counts are read from one exported snapshot, so the restore test can demand equal
# counts table by table, however busy the hospital is while the backup runs.
coproc SNAP { psql "$BACKUP_DATABASE_URL" -X -Atq -F ' ' -v ON_ERROR_STOP=1 2>&1; }
exec {SNAP_IN}>&"${SNAP[1]}" {SNAP_OUT}<&"${SNAP[0]}"
printf "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSELECT pg_export_snapshot();\n" >&"$SNAP_IN"
read -r -t 60 SNAPSHOT <&"$SNAP_OUT"
[[ "$SNAPSHOT" =~ ^[0-9A-F-]+$ ]]
printf '%s\nSELECT '"'"'__end__'"'"';\n' "$COUNT_SQL" >&"$SNAP_IN"
: > "$WORK/snapshot.txt"
while read -r -t 300 line <&"$SNAP_OUT"; do
  [[ "$line" == "__end__" ]] && break
  printf '%s\n' "$line" >> "$WORK/snapshot.txt"
done
[[ "$line" == "__end__" ]]
LC_ALL=C sort -o "$WORK/snapshot.txt" "$WORK/snapshot.txt"
# --enable-row-security: the backup role is not exempt from RLS; with no branch set, the policies let it
# read every row (system context, migrations 0005/0109). The restore test proves nothing was hidden.
# --exclude-schema=neon_auth: everything the hospital owns lives in public. Neon keeps its own managed
# auth schema (neon_auth) on the same database and the read-only backup role cannot read it, which made
# pg_dump stop at "permission denied for schema neon_auth" before writing anything. Excluding it (rather
# than selecting --schema=public) also keeps CREATE SCHEMA public out of the dump, so it restores into a
# database whose public schema already exists — the restore test in this workflow and any scratch copy.
pg_dump --format=custom --compress=9 --no-owner --no-privileges --enable-row-security \
        --exclude-schema=neon_auth \
        --snapshot="$SNAPSHOT" --file="$WORK/$NAME" "$BACKUP_DATABASE_URL"
printf 'COMMIT;\n\\q\n' >&"$SNAP_IN"
exec {SNAP_IN}>&- {SNAP_OUT}<&-
wait "$SNAP_PID" 2>/dev/null || true
pg_restore --list "$WORK/$NAME" > "$WORK/toc.txt"
TABLES_IN_DUMP="$(grep -c ' TABLE DATA ' "$WORK/toc.txt" || true)"
SIZE_DUMP="$(du -h "$WORK/$NAME" | cut -f1)"
log "dump ok"

RESTORE_LINE="اختبار الاسترجاع / Restore test: غير مفعّل / skipped"
if [[ -n "${RESTORE_CHECK_URL:-}" ]]; then
  STEP="restore test"
  log "restoring into a scratch database"
  pg_restore --no-owner --no-privileges --exit-on-error -d "$RESTORE_CHECK_URL" "$WORK/$NAME"
  # Counts taken after the dump can only be equal or higher (new rows since); a table with fewer rows in
  # the restored copy, or a table missing from it, means the backup is incomplete.
  psql "$RESTORE_CHECK_URL" -X -Atq -F ' ' -v ON_ERROR_STOP=1 -c "$COUNT_SQL" | LC_ALL=C sort > "$WORK/restored.txt"
  # Same snapshot as the dump, so every table must come back with exactly the same number of rows.
  if ! diff -q "$WORK/snapshot.txt" "$WORK/restored.txt" >/dev/null; then
    REPORT="الجداول المختلفة بين القاعدة والنسخة المسترجعة / Tables that differ (table rows):
$(diff "$WORK/snapshot.txt" "$WORK/restored.txt" | grep '^[<>]' | head -20)
"
    false
  fi
  RESTORED_TABLES="$(wc -l < "$WORK/restored.txt")"
  PATIENTS="$(awk '$1 == "patients" {print $2}' "$WORK/restored.txt")"
  RESTORE_LINE="اختبار الاسترجاع / Restore test: نجح / passed — ${RESTORED_TABLES} جدول، ${PATIENTS:-0} مريض"
  log "restore test ok"
fi

STEP="encrypt"
log "encrypting"
gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 3 \
    --symmetric --cipher-algo AES256 --output "$WORK/$NAME.gpg" "$WORK/$NAME" 3<<<"$BACKUP_PASSPHRASE"
rm -f "$WORK/$NAME"
SHA="$(sha256sum "$WORK/$NAME.gpg" | cut -d' ' -f1)"
SIZE_ENC="$(du -h "$WORK/$NAME.gpg" | cut -f1)"

PLACES=""
if [[ -n "${BACKUP_OUT_DIR:-}" ]]; then
  STEP="keep"
  mkdir -p "$BACKUP_OUT_DIR"
  cp "$WORK/$NAME.gpg" "$BACKUP_OUT_DIR/$NAME.gpg"
  printf '%s  %s\n' "$SHA" "$NAME.gpg" > "$BACKUP_OUT_DIR/$NAME.gpg.sha256"
  PLACES="GitHub → Actions → Database backup → هذا التشغيل / this run → Artifacts → $NAME.gpg
"
  log "kept for the artifact"
fi

KEPT="-"
if [[ "$DRIVE" == "on" ]]; then
STEP="upload"
log "uploading to Google Drive"
rclone copyto --quiet "$WORK/$NAME.gpg" "gdrive:$DRIVE_FOLDER/$NAME.gpg"
REMOTE_SHA="$(rclone hashsum sha256 --quiet "gdrive:$DRIVE_FOLDER/$NAME.gpg" 2>/dev/null | cut -d' ' -f1 || true)"
if [[ -n "$REMOTE_SHA" && "$REMOTE_SHA" != "$SHA" ]]; then
  REPORT="الملف المرفوع لا يطابق الأصل / uploaded file does not match"
  false
fi
REMOTE_SIZE="$(rclone size --json "gdrive:$DRIVE_FOLDER/$NAME.gpg" | sed -n 's/.*"bytes":\([0-9]*\).*/\1/p')"
[[ "${REMOTE_SIZE:-0}" -eq "$(stat -c %s "$WORK/$NAME.gpg")" ]]
log "upload ok"

STEP="retention"
rclone delete --quiet --min-age "${RETENTION_DAYS}d" --include 'hospital-*.dump.gpg' "gdrive:$DRIVE_FOLDER"
KEPT="$(rclone lsf --include 'hospital-*.dump.gpg' "gdrive:$DRIVE_FOLDER" | wc -l)"
log "retention ok"
PLACES="${PLACES}Google Drive → $DRIVE_FOLDER → $NAME.gpg
"
fi

STEP="report"
send_mail "✅ نسخة احتياطية ناجحة — $STAMP" "تمت النسخة الاحتياطية لقاعدة بيانات المستشفى بنجاح.
Hospital database backup completed.

الوقت / Time (UTC): $STAMP
الملف / File:
$PLACESالحجم / Size: $SIZE_ENC (مشفّر / encrypted, AES-256) — قبل التشفير $SIZE_DUMP
الجداول في النسخة / Tables in dump: $TABLES_IN_DUMP
$RESTORE_LINE
SHA-256: $SHA
النسخ المحفوظة في Drive / Copies kept in Drive: $KEPT (آخر $RETENTION_DAYS يوم)

لفتح النسخة تحتاج كلمة سر التشفير (BACKUP_PASSPHRASE)."
log "done"

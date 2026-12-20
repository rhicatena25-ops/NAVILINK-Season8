#!/bin/bash
# Nightly MySQL backup for NAVILINK on a cPanel account (checklist section 8: schedule backups and keep a copy OFF the server).
#
#   cPanel » Cron Jobs » add:   30 2 * * *   /home/CPUSER/navilink/deploy/cpanel/backup.sh
#
# It reads the database settings from the app's .env (nothing to edit here), writes ~/backups/navilink-YYYY-MM-DD.sql.gz,
# keeps the last 14 days, and - if NAVILINK_BACKUP_RSYNC=user@other-server:/path/ is set in .env - copies the file to another machine.
set -euo pipefail
umask 077
APP="$(cd "$(dirname "$0")/../.." && pwd)"
PY="$APP/venv/bin/python"; [ -x "$PY" ] || PY=python3
DEST="${NAVILINK_BACKUP_DIR:-$HOME/backups}"; mkdir -p "$DEST"

# read the settings through config.py so .env quoting/comments behave exactly like the app
eval "$(cd "$APP" && "$PY" - <<'PYEOF'
import shlex, config
for k, v in (('DBH', config.DB_HOST), ('DBP', config.DB_PORT), ('DBU', config.DB_USER), ('DBN', config.DB_NAME),
             ('MYSQL_PWD', config.DB_PASSWORD), ('RSYNC_TO', config.env('NAVILINK_BACKUP_RSYNC'))):
    print(f'{k}={shlex.quote(str(v))}')
PYEOF
)"
export MYSQL_PWD                                   # keeps the password out of the process list

FILE="$DEST/navilink-$(date +%F).sql.gz"
mysqldump -h "$DBH" -P "$DBP" -u "$DBU" --single-transaction --routines --triggers --no-tablespaces "$DBN" | gzip > "$FILE.part"
mv "$FILE.part" "$FILE"
find "$DEST" -name 'navilink-*.sql.gz' -mtime +14 -delete
[ -n "$RSYNC_TO" ] && rsync -a "$FILE" "$RSYNC_TO"
echo "Backup written: $FILE ($(du -h "$FILE" | cut -f1))"

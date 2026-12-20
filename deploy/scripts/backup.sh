#!/usr/bin/env bash
# Sauvegarde quotidienne de la base Eclesify (14 jours conservés).
# Tâche cron (root) : 30 3 * * * cd /tmp && sudo -u eclesify -H bash /home/eclesify/app/api/deploy/scripts/backup.sh
# (« cd /tmp » et -H : sans eux, l'utilisateur eclesify démarre dans /root, où il n'a pas accès)
set -euo pipefail
DIR=/home/eclesify/app/backups
mkdir -p "$DIR"
URL=$(grep -E '^DATABASE_URL=' /home/eclesify/app/api/.env | cut -d= -f2- | tr -d '"' | sed 's/?schema=public//')
pg_dump --format=custom --no-owner "$URL" > "$DIR/eclesify-$(date +%Y%m%d-%H%M).dump"
find "$DIR" -name 'eclesify-*.dump' -mtime +14 -delete

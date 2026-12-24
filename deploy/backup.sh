#!/bin/sh
# Writes the database to a file: deploy/backup.sh DIRECTORY
# Keeps the newest 14 (CODECITY_KEEP_BACKUPS). Safe while the service runs.
set -eu
[ $# -eq 1 ] || { echo "usage: deploy/backup.sh DIRECTORY" >&2; exit 2; }
mkdir -p "$1"
directory=$(cd "$1" && pwd)
cd "$(dirname "$0")/.."
umask 077

file="$directory/codecity-$(date -u +%Y%m%dT%H%M%SZ).dump"
# Left out: streaming chunks, which are void after an hour, and the hashes that stand for visitors.
docker compose exec -T db pg_dump --username=postgres --dbname=codecity --format=custom \
    --exclude-table-data=chunks --exclude-table-data=rate_limits > "$file.part"
# A dump that cannot be listed cannot be restored.
docker compose exec -T db pg_restore --list < "$file.part" > /dev/null
mv "$file.part" "$file"
echo "$file"

find "$directory" -maxdepth 1 -name 'codecity-*.dump' | sort -r |
    tail -n "+$((${CODECITY_KEEP_BACKUPS:-14} + 1))" | while IFS= read -r old; do rm -- "$old"; done

#!/bin/sh
# Puts a backup in place of the current database: deploy/restore.sh FILE
# The backup is loaded beside the running database first, so a bad file changes nothing. The
# database it replaces is kept as `codecity_replaced` until the next restore.
set -eu
[ $# -eq 1 ] && [ -r "$1" ] || { echo "usage: deploy/restore.sh FILE" >&2; exit 2; }
file=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
cd "$(dirname "$0")/.."
sql() { docker compose exec -T db psql --username=postgres --dbname=postgres --quiet --set=ON_ERROR_STOP=1; }

sql <<'SQL'
DROP DATABASE IF EXISTS codecity_restoring WITH (FORCE);
CREATE DATABASE codecity_restoring OWNER codecity;
SQL
docker compose exec -T db pg_restore --username=postgres --dbname=codecity_restoring \
    --no-privileges --exit-on-error < "$file"

docker compose stop api worker
sql <<'SQL'
DROP DATABASE IF EXISTS codecity_replaced WITH (FORCE);
SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname = 'codecity' \g /dev/null
ALTER DATABASE codecity RENAME TO codecity_replaced;
ALTER DATABASE codecity_restoring RENAME TO codecity;
SQL
# Brings an older schema up to date, sets the services' rights and starts them.
docker compose up --detach --wait

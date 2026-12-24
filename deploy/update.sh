#!/bin/sh
# Builds and starts the version that is checked out: git pull --ff-only && deploy/update.sh BACKUP_DIRECTORY
# A job that is running is handed back to the queue and starts again on the new worker.
set -eu
[ $# -eq 1 ] || { echo "usage: deploy/update.sh BACKUP_DIRECTORY" >&2; exit 2; }
directory="$1"
"$(dirname "$0")/backup.sh" "$directory"
cd "$(dirname "$0")/.."

# What runs now stays available as :previous. See "Going back" in docs/DEPLOY.md.
for image in code-city-api code-city-worker code-city-web; do
    docker image tag "$image:latest" "$image:previous"
done
# The service keeps running while this builds.
docker compose pull --ignore-buildable --quiet
docker compose build --pull
docker compose up --detach --wait

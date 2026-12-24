#!/bin/sh
# Makes this installation's secrets on the first start and leaves them alone afterwards.
# Each service mounts only its own directory.
set -eu

random() { head -c 32 /dev/urandom | od -An -v -tx1 | tr -d ' \n'; }
store() { # path, value: written beside and renamed, so a file is never half there
    printf '%s' "$2" > "$1.new"
    mv "$1.new" "$1"
}

[ -s /secrets/db/postgres_password ] || store /secrets/db/postgres_password "$(random)"
[ -s /secrets/db/app_password ] || store /secrets/db/app_password "$(random)"
url="postgresql://codecity:$(cat /secrets/db/app_password)@db:5432/codecity"
store /secrets/worker/codecity_database_url "$url"
store /secrets/api/codecity_database_url "$url"
[ -s /secrets/api/codecity_client_hash_key ] || store /secrets/api/codecity_client_hash_key "$(random)"

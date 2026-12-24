#!/bin/sh
# Makes this installation's secrets on the first start and leaves them alone afterwards.
# Each service mounts only its own directory.
set -eu

random() { head -c 32 /dev/urandom | od -An -v -tx1 | tr -d ' \n'; }
store() { # path, value: written beside and renamed, so a file is never half there
    printf '%s' "$2" > "$1.new"
    mv "$1.new" "$1"
}
password() { # role: made once, and read back on every later start
    [ -s "/secrets/db/$1_password" ] || store "/secrets/db/$1_password" "$(random)"
    cat "/secrets/db/$1_password"
}
database_url() { printf 'postgresql://%s:%s@db:5432/codecity' "$1" "$(password "$1")"; }

password postgres > /dev/null
store /secrets/migrate/codecity_database_url "$(database_url codecity)"
store /secrets/api/codecity_database_url "$(database_url codecity_api)"
store /secrets/worker/codecity_database_url "$(database_url codecity_worker)"
[ -s /secrets/api/codecity_client_hash_key ] || store /secrets/api/codecity_client_hash_key "$(random)"

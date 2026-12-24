#!/bin/sh
# Three roles, none of them a superuser, because a superuser could run programs on the database
# server. `codecity` owns the database and is used only by migrations; what the API and the worker
# may touch is in grants.sql. Runs on every start, so a database from an older version gets them too.
set -eu
password() { cat "/run/secrets/codecity/$1_password"; }
PGPASSWORD="$(password postgres)" psql --quiet --host=db --username=postgres \
    --set ON_ERROR_STOP=1 \
    --set owner="$(password codecity)" \
    --set api="$(password codecity_api)" \
    --set worker="$(password codecity_worker)" <<'SQL'
SELECT 'CREATE ROLE ' || role FROM unnest(ARRAY['codecity', 'codecity_api', 'codecity_worker']) AS role
WHERE role NOT IN (SELECT rolname FROM pg_roles) \gexec
ALTER ROLE codecity LOGIN PASSWORD :'owner' NOSUPERUSER NOCREATEDB NOCREATEROLE;
ALTER ROLE codecity_api LOGIN PASSWORD :'api' NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 40;
ALTER ROLE codecity_worker LOGIN PASSWORD :'worker' NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 40;
SELECT 'CREATE DATABASE codecity OWNER codecity'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'codecity') \gexec
REVOKE ALL ON DATABASE codecity FROM PUBLIC;
GRANT CONNECT ON DATABASE codecity TO codecity_api, codecity_worker;
SQL

#!/bin/sh
# The services use a role that owns its database and is no superuser: a superuser could run
# programs on the database server.
set -eu
psql --set ON_ERROR_STOP=1 --set password="$(cat /run/secrets/codecity/app_password)" <<'SQL'
CREATE ROLE codecity LOGIN PASSWORD :'password' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE DATABASE codecity OWNER codecity;
REVOKE ALL ON DATABASE codecity FROM PUBLIC;
SQL

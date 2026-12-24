"""Applies the numbered files in migrations/ in order. Run with `python -m codecity.server.migrate`."""

from __future__ import annotations

import hashlib
import logging
import re
from dataclasses import dataclass
from importlib import resources

import psycopg

from codecity.server import logs
from codecity.server.config import DatabaseSettings, load
from codecity.server.db import conninfo

_log = logging.getLogger("codecity.migrate")
_LOCK = 0x636974790001
_FILE = re.compile(r"(\d{4})_[a-z0-9_]+\.sql")


class MigrationError(RuntimeError):
    pass


@dataclass(frozen=True, slots=True)
class Migration:
    version: int
    name: str
    sql: str

    @property
    def checksum(self) -> str:
        return hashlib.sha256(self.sql.encode()).hexdigest()


def bundled() -> list[Migration]:
    found = []
    for entry in resources.files("codecity.server").joinpath("migrations").iterdir():
        if match := _FILE.fullmatch(entry.name):
            found.append(Migration(int(match[1]), entry.name, entry.read_text("utf-8")))
    return sorted(found, key=lambda m: m.version)


def migrate(url: str, migrations: list[Migration] | None = None) -> list[int]:
    """Bring the schema up to date and return the versions applied. Safe to run concurrently."""
    wanted = bundled() if migrations is None else migrations
    if [m.version for m in wanted] != list(range(1, len(wanted) + 1)):
        raise MigrationError("migrations must be numbered 1, 2, 3, ... without gaps")
    done = []
    with psycopg.connect(conninfo(url, "codecity-migrate"), autocommit=True) as connection:
        # Waiting for another migrator is expected, so the usual lock timeout does not apply.
        connection.execute("SET lock_timeout = 0; SET statement_timeout = 0")
        connection.execute("SELECT pg_advisory_lock(%s)", [_LOCK])
        connection.execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, name text NOT NULL,"
            " checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())"
        )
        rows = connection.execute("SELECT version, checksum FROM schema_migrations").fetchall()
        applied: dict[int, str] = dict(rows)
        if unknown := applied.keys() - {m.version for m in wanted}:
            raise MigrationError(f"the database has migrations this build does not know: {sorted(unknown)}")
        for migration in wanted:
            if migration.version in applied:
                if applied[migration.version] != migration.checksum:
                    raise MigrationError(f"{migration.name} was changed after it had been applied")
                continue
            with connection.transaction():
                connection.execute(migration.sql.encode())
                connection.execute(
                    "INSERT INTO schema_migrations (version, name, checksum) VALUES (%s, %s, %s)",
                    [migration.version, migration.name, migration.checksum],
                )
            done.append(migration.version)
    return done


def main() -> None:
    settings = load(DatabaseSettings)
    logs.configure(settings.log_level)
    applied = migrate(settings.database_url.get_secret_value())
    logs.event(_log, "migrated", applied=applied)


if __name__ == "__main__":
    main()

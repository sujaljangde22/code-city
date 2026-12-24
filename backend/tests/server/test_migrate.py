from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor

import psycopg
import pytest

from codecity.server.migrate import Migration, MigrationError, bundled, migrate


def test_concurrent_runs_apply_each_migration_once(database_factory) -> None:
    url = database_factory()
    with ThreadPoolExecutor(8) as executor:
        results = list(executor.map(lambda _: migrate(url), range(8)))
    assert sorted(results, key=len) == [[]] * 7 + [[m.version for m in bundled()]]


def test_a_failing_migration_leaves_nothing_behind(database_factory) -> None:
    url = database_factory()
    good = Migration(1, "0001_good.sql", "CREATE TABLE a (x int)")
    bad = Migration(2, "0002_bad.sql", "CREATE TABLE b (x int); SELECT 1/0")
    with pytest.raises(psycopg.errors.DivisionByZero):
        migrate(url, [good, bad])
    with psycopg.connect(url) as connection:
        assert connection.execute("SELECT to_regclass('a') IS NOT NULL, to_regclass('b')").fetchone() == (
            True,
            None,
        )
    fixed = Migration(2, "0002_bad.sql", "CREATE TABLE b (x int)")
    assert migrate(url, [good, fixed]) == [2]


def test_refuses_edited_and_unknown_migrations(database_factory) -> None:
    url = database_factory()
    first = Migration(1, "0001_a.sql", "SELECT 1")
    second = Migration(2, "0002_b.sql", "SELECT 2")
    migrate(url, [first, second])
    with pytest.raises(MigrationError, match="was changed"):
        migrate(url, [Migration(1, "0001_a.sql", "SELECT 3"), second])
    with pytest.raises(MigrationError, match="does not know"):
        migrate(url, [first])


def test_versions_must_not_have_gaps() -> None:
    with pytest.raises(MigrationError, match="without gaps"):
        migrate("", [Migration(2, "0002_b.sql", "")])

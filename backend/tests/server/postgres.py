"""Fixtures for tests that need a real Postgres. Without TEST_DATABASE_URL they are skipped."""

from __future__ import annotations

import os
import uuid
from collections.abc import Iterator

import psycopg
import pytest
from psycopg.conninfo import make_conninfo

from codecity.server.migrate import migrate


@pytest.fixture(scope="session")
def database_factory() -> Iterator[object]:
    """Creates throwaway databases next to the one in TEST_DATABASE_URL, which stays untouched."""
    admin = os.environ.get("TEST_DATABASE_URL")
    if not admin:
        pytest.skip("TEST_DATABASE_URL is not set")
    created = []

    def create() -> str:
        name = f"codecity_test_{uuid.uuid4().hex[:12]}"
        with psycopg.connect(admin, autocommit=True) as connection:
            connection.execute(f"CREATE DATABASE {name}")
        created.append(name)
        return make_conninfo(admin, dbname=name)

    yield create
    with psycopg.connect(admin, autocommit=True) as connection:
        for name in created:
            connection.execute(f"DROP DATABASE {name} WITH (FORCE)")


@pytest.fixture(scope="session")
def migrated_database(database_factory) -> str:
    url = database_factory()
    migrate(url)
    return url


@pytest.fixture
def database(migrated_database: str) -> str:
    with psycopg.connect(migrated_database, autocommit=True) as connection:
        connection.execute("TRUNCATE jobs, job_events, chunks, cities, rate_limits")
    return migrated_database


@pytest.fixture
def sql(database: str) -> Iterator[psycopg.Connection]:
    with psycopg.connect(database, autocommit=True) as connection:
        yield connection

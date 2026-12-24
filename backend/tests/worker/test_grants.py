"""docker/grants.sql gives the API and the worker what they need, and nothing that matters more."""

from __future__ import annotations

import gzip
import uuid
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path

import psycopg
import pytest
from psycopg.conninfo import make_conninfo
from psycopg_pool import ConnectionPool
from server.live import read_events, serve

from codecity.engine.model import AnalysisError
from codecity.server.migrate import migrate
from codecity.worker.errors import network_error
from codecity.worker.queue import JobQueue, NewCity, Retention, RetryPolicy

GRANTS = Path(__file__).resolve().parents[3] / "docker" / "grants.sql"
CITY = NewCity("a" * 40, "0.1.0", gzip.compress(b"x"), 9, 3, 2, 100, 200)


@dataclass
class Roles:
    owner: str
    api: str
    worker: str


@pytest.fixture
def roles(database_factory: Callable[[], str]) -> Iterator[Roles]:
    """A database set up as docker-compose.yml does it, with throwaway names for the two roles."""
    owner = database_factory()
    migrate(owner)
    names = {role: f"{role}_{uuid.uuid4().hex[:8]}" for role in ("codecity_api", "codecity_worker")}
    script = "\n".join(
        line for line in GRANTS.read_text(encoding="utf-8").splitlines() if not line.startswith("\\")
    )
    for role, name in names.items():
        script = script.replace(role, name)
    with psycopg.connect(owner, autocommit=True) as sql:
        for name in names.values():
            sql.execute(f"CREATE ROLE {name} LOGIN PASSWORD 'throwaway' NOSUPERUSER")
        sql.execute(script)
        urls = [make_conninfo(owner, user=name, password="throwaway") for name in names.values()]
        yield Roles(owner, *urls)
        for name in names.values():
            sql.execute(f"DROP OWNED BY {name}")
            sql.execute(f"DROP ROLE {name}")


def test_every_step_works_with_its_own_role(roles: Roles) -> None:
    keep = Retention(timedelta(0), timedelta(days=7), timedelta(days=30), 0, 0)
    with (
        serve(roles.api, submit_burst=1) as live,
        ConnectionPool(roles.worker, min_size=1, max_size=2) as pool,
        psycopg.connect(roles.worker, autocommit=True) as heart,
        psycopg.connect(roles.owner, autocommit=True) as sql,
    ):
        queue = JobQueue(pool, worker="w", lease_seconds=30, retry=RetryPolicy(2, 0))
        job = live.http.post("/api/jobs", json={"url": "o/r"}).json()["job"]["id"]
        assert live.http.post("/api/jobs", json={"url": "o/other"}).status_code == 429

        queue.release(queue.claim())
        assert queue.fail(queue.claim(), network_error())
        claim = queue.claim()
        queue.extend_lease(heart, claim)
        queue.progress(claim, "parse", 0.5, "")
        queue.add_chunk(claim, "skeleton", None, gzip.compress(b"x"))
        assert not queue.finish_from_cache(claim, CITY.sha, CITY.engine)
        queue.finish(claim, CITY)
        with live.http.stream("GET", f"/api/jobs/{job}/events") as response:
            done = list(read_events(response.iter_lines()))[-1]
        assert live.http.get(f"/api/jobs/{job}/chunks/0").status_code == 200
        assert live.http.get("/api/cities").json() == {"cities": [done.data["city"]]}
        assert live.http.get("/api/cities/o/r").json() == done.data["city"]
        assert live.http.get(done.data["city"]["url"]).status_code == 200

        for name in ("r", "s", "t"):
            sql.execute("INSERT INTO jobs (owner, name) VALUES ('o', %s)", [name])
        assert queue.finish_from_cache(queue.claim(), CITY.sha, CITY.engine)
        assert not queue.fail(queue.claim(), AnalysisError("empty_repo", "Empty."))
        queue.claim()
        sql.execute("UPDATE jobs SET lease_until = now() WHERE state = 'running'")
        assert len(queue.reap()) == 1
        sql.execute("UPDATE rate_limits SET tat = now() - interval '2 days'")
        removed = queue.clean(keep)
        assert (removed["chunks"], removed["rate_limits"]) == (1, 1)


@pytest.mark.parametrize(
    ("role", "statement"),
    [
        ("api", "UPDATE jobs SET state = 'failed'"),
        ("api", "DELETE FROM jobs"),
        ("api", "INSERT INTO cities (owner) VALUES ('o')"),
        ("api", "UPDATE cities SET artifact = ''"),
        ("api", "INSERT INTO chunks VALUES (gen_random_uuid(), 0, '')"),
        ("api", "CREATE TABLE t ()"),
        ("worker", "INSERT INTO jobs (owner, name) VALUES ('o', 'r')"),
        ("worker", "UPDATE cities SET artifact = ''"),
        ("worker", "SELECT client FROM rate_limits"),
        ("worker", "CREATE TABLE t ()"),
        ("worker", "UPDATE schema_migrations SET version = 0"),
    ],
)
def test_what_is_refused(roles: Roles, role: str, statement: str) -> None:
    with (
        psycopg.connect(getattr(roles, role), autocommit=True) as sql,
        pytest.raises(psycopg.errors.InsufficientPrivilege),
    ):
        sql.execute(statement)

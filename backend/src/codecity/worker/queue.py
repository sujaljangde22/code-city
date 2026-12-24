"""The job queue in Postgres.

A claim is a job id plus its attempt number. The number goes up with every claim, and every
write first locks the job row on exactly that number, so a worker that lost its job, however
late it wakes up, can change nothing.
"""

from __future__ import annotations

import random
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import timedelta
from typing import Any, LiteralString
from uuid import UUID

import psycopg
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool

from codecity.engine.model import AnalysisError
from codecity.server.cities import SUMMARY_COLUMNS, summary
from codecity.server.db import JOBS_CHANNEL, TURN
from codecity.server.repo import RepoRef
from codecity.worker.errors import LeaseLost

_MAX_BACKOFF = 300.0
_REAP_BATCH = 20
_IN_USE = timedelta(minutes=10)  # a browser may be about to fetch what is younger, so it stays
_FORGET_CLIENTS = timedelta(days=1)  # long after `busy_until`, which this role cannot read
_JANITOR_LOCK = 0x636974790003

Cursor = psycopg.Cursor[tuple[Any, ...]]


@dataclass(frozen=True, slots=True)
class Claim:
    job_id: UUID
    repo: RepoRef
    attempt: int


@dataclass(frozen=True, slots=True)
class NewCity:
    sha: str
    engine: str
    gzipped: bytes
    raw_bytes: int
    files: int
    commits: int
    first_commit: int
    last_commit: int


@dataclass(frozen=True, slots=True)
class RetryPolicy:
    max_failures: int
    backoff_seconds: float

    def delay(self, failures: int) -> float:
        """Exponential, with jitter so that jobs that failed together do not return together."""
        ceiling = min(_MAX_BACKOFF, self.backoff_seconds * 2 ** (failures - 1))
        return ceiling * random.uniform(0.5, 1)  # noqa: S311 - not a secret


@dataclass(frozen=True, slots=True)
class Retention:
    chunks: timedelta
    jobs: timedelta
    superseded_cities: timedelta
    chunk_bytes: int
    city_bytes: int


class JobQueue:
    def __init__(
        self, pool: ConnectionPool, *, worker: str, lease_seconds: float, retry: RetryPolicy
    ) -> None:
        self._pool = pool
        self._worker = worker
        self._lease = timedelta(seconds=lease_seconds)
        self._retry = retry

    def claim(self) -> Claim | None:
        with self._pool.connection() as connection, connection.cursor() as cursor:
            row = cursor.execute(
                """
                WITH next AS (
                    SELECT id FROM jobs WHERE state = 'queued' AND run_at <= now()
                    ORDER BY run_at + earlier * %s LIMIT 1 FOR UPDATE SKIP LOCKED
                )
                UPDATE jobs SET state = 'running', stage = 'clone', attempt = attempt + 1,
                                lease_until = now() + %s, worker = %s
                  FROM next WHERE jobs.id = next.id
                RETURNING jobs.id, owner, name, attempt
                """,
                [TURN, self._lease, self._worker],
            ).fetchone()
            if row is None:
                return None
            job_id, owner, name, attempt = row
            if attempt > 1:
                # Chunks of the earlier attempt are void, and so are the events that point to them.
                cursor.execute("DELETE FROM chunks WHERE job_id = %s", [job_id])
                cursor.execute("DELETE FROM job_events WHERE job_id = %s AND type = 'chunk'", [job_id])
                _append(cursor, job_id, "retry", {"attempt": attempt})
            return Claim(job_id, RepoRef(owner, name), attempt)

    def extend_lease(self, connection: psycopg.Connection, claim: Claim) -> None:
        cursor = connection.execute(
            "UPDATE jobs SET lease_until = now() + %s WHERE id = %s AND state = 'running' AND attempt = %s",
            [self._lease, claim.job_id, claim.attempt],
        )
        if cursor.rowcount == 0:
            raise LeaseLost

    def progress(self, claim: Claim, stage: str, progress: float, message: str) -> None:
        """A second attempt starts from the beginning, but what people see does not go back."""
        with self._owned(claim) as cursor:
            row = cursor.execute(
                "UPDATE jobs SET stage = %s, progress = greatest(progress, %s) WHERE id = %s"
                " RETURNING progress",
                [stage, progress, claim.job_id],
            ).fetchone()
            data = {"stage": stage, "progress": _value(row), "message": message}
            _append(cursor, claim.job_id, "progress", data)

    def add_chunk(self, claim: Claim, kind: str, district: int | None, gzipped: bytes) -> None:
        """Sequence numbers go on across attempts, so a chunk URL never changes its content."""
        with self._owned(claim) as cursor:
            row = cursor.execute(
                "UPDATE jobs SET next_chunk_seq = next_chunk_seq + 1 WHERE id = %s"
                " RETURNING next_chunk_seq - 1",
                [claim.job_id],
            ).fetchone()
            seq = _value(row)
            cursor.execute(
                "INSERT INTO chunks (job_id, seq, data) VALUES (%s, %s, %s)", [claim.job_id, seq, gzipped]
            )
            data = {"seq": seq, "kind": kind, "url": f"/api/jobs/{claim.job_id}/chunks/{seq}"}
            _append(
                cursor, claim.job_id, "chunk", data if district is None else data | {"district": district}
            )

    def finish_from_cache(self, claim: Claim, sha: str, engine: str) -> bool:
        with self._owned(claim) as cursor:
            row = cursor.execute(
                "UPDATE cities SET head_seen_at = now() WHERE repo_key = %s AND sha = %s AND engine = %s"
                " RETURNING id",
                [claim.repo.key, sha, engine],
            ).fetchone()
            if row is None:
                return False
            self._succeed(cursor, claim, row[0])
            return True

    def finish(self, claim: Claim, city: NewCity) -> None:
        """Publish the city and end the job in one transaction: neither exists without the other."""
        with self._owned(claim) as cursor:
            row = cursor.execute(
                """
                INSERT INTO cities (owner, name, sha, engine, artifact, raw_bytes, files, commits,
                                    first_commit, last_commit)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (repo_key, sha, engine) DO UPDATE SET head_seen_at = now()
                RETURNING id
                """,
                [claim.repo.owner, claim.repo.name, city.sha, city.engine, city.gzipped, city.raw_bytes,
                 city.files, city.commits, city.first_commit, city.last_commit],
            ).fetchone()  # fmt: skip
            self._succeed(cursor, claim, _value(row))

    def fail(self, claim: Claim, error: AnalysisError) -> bool:
        """End the job, or queue it again if a retry can help. Returns whether it will be retried."""
        with self._owned(claim) as cursor:
            row = cursor.execute("SELECT failures FROM jobs WHERE id = %s", [claim.job_id]).fetchone()
            return self._retry_or_fail(cursor, claim.job_id, _value(row), error)

    def release(self, claim: Claim) -> None:
        """Hand the job back because this worker stops. Not a failure, so it costs no retry."""
        with self._owned(claim) as cursor:
            self._requeue(cursor, claim.job_id, 0, "The worker is restarting")

    def reap(self) -> list[UUID]:
        """Take back jobs whose worker went silent."""
        error = AnalysisError("internal", "The analysis kept crashing on this repository.", retryable=True)
        with self._pool.connection() as connection, connection.cursor() as cursor:
            rows = cursor.execute(
                "SELECT id, failures FROM jobs WHERE state = 'running' AND lease_until < now()"
                " ORDER BY lease_until LIMIT %s FOR UPDATE SKIP LOCKED",
                [_REAP_BATCH],
            ).fetchall()
            for job_id, failures in rows:
                self._retry_or_fail(cursor, job_id, failures, error)
            return [job_id for job_id, _ in rows]

    def clean(self, keep: Retention) -> dict[str, int]:
        """Delete what nobody needs any more, and the least recently seen of what takes too much
        space. One worker at a time is enough."""
        parameters = {
            "in_use": _IN_USE,
            "clients": _FORGET_CLIENTS,
            "chunks": keep.chunks,
            "jobs": keep.jobs,
            "superseded": keep.superseded_cities,
            "chunk_bytes": keep.chunk_bytes,
            "city_bytes": keep.city_bytes,
        }
        # Sizes are read from the TOAST pointers, not from the data.
        void = """
            SELECT id FROM (
                SELECT id, finished_at, sum(bytes) OVER (ORDER BY finished_at DESC, id) AS total
                  FROM jobs JOIN (SELECT job_id, sum(octet_length(data)) AS bytes FROM chunks GROUP BY 1) c
                    ON job_id = id
                 WHERE finished_at IS NOT NULL
            ) j
             WHERE finished_at < now() - %(chunks)s
                OR (total > %(chunk_bytes)s AND finished_at < now() - %(in_use)s)
            """
        statements: dict[str, LiteralString] = {
            "chunks": "DELETE FROM chunks WHERE job_id = ANY(%(void)s)",
            # The terminal event stays: it answers whoever comes back later.
            "events": """
                DELETE FROM job_events WHERE job_id = ANY(%(void)s) AND type NOT IN ('done', 'failed')""",
            "jobs": "DELETE FROM jobs WHERE finished_at < now() - %(jobs)s",
            "cities": """
                DELETE FROM cities c
                 WHERE (head_seen_at < now() - %(superseded)s AND EXISTS (
                           SELECT 1 FROM cities n
                            WHERE n.repo_key = c.repo_key AND n.head_seen_at > c.head_seen_at))
                    OR (head_seen_at < now() - %(in_use)s AND id IN (
                           SELECT id FROM (
                               SELECT id, sum(octet_length(artifact))
                                              OVER (ORDER BY head_seen_at DESC, id DESC) AS total
                                 FROM cities) s
                            WHERE total > %(city_bytes)s))
                """,
            "rate_limits": "DELETE FROM rate_limits WHERE tat < now() - %(clients)s",
        }
        with self._pool.connection() as connection, connection.cursor() as cursor:
            locked = cursor.execute("SELECT pg_try_advisory_xact_lock(%s)", [_JANITOR_LOCK]).fetchone()
            if not _value(locked):
                return {}
            parameters["void"] = [job_id for (job_id,) in cursor.execute(void, parameters).fetchall()]
            return {what: cursor.execute(sql, parameters).rowcount for what, sql in statements.items()}

    @contextmanager
    def _owned(self, claim: Claim) -> Iterator[Cursor]:
        """A transaction that holds the job's row, or LeaseLost."""
        with self._pool.connection() as connection, connection.cursor() as cursor:
            row = cursor.execute(
                "SELECT 1 FROM jobs WHERE id = %s AND state = 'running' AND attempt = %s FOR UPDATE",
                [claim.job_id, claim.attempt],
            ).fetchone()
            if row is None:
                raise LeaseLost
            yield cursor

    def _succeed(self, cursor: Cursor, claim: Claim, city_id: int) -> None:
        cursor.execute(
            "UPDATE jobs SET state = 'succeeded', progress = 1, city_id = %s, lease_until = NULL,"
            " finished_at = now() WHERE id = %s",
            [city_id, claim.job_id],
        )
        query = f"SELECT {SUMMARY_COLUMNS} FROM cities c WHERE c.id = %s"  # noqa: S608 - a constant
        row = cursor.execute(query, [city_id]).fetchone()
        if row is None:
            raise LookupError("the city vanished inside its own transaction")
        _append(cursor, claim.job_id, "done", {"city": summary(row)})

    def _retry_or_fail(self, cursor: Cursor, job_id: UUID, failures: int, error: AnalysisError) -> bool:
        failures += 1
        cursor.execute("UPDATE jobs SET failures = %s WHERE id = %s", [failures, job_id])
        if error.retryable and failures < self._retry.max_failures:
            delay = self._retry.delay(failures)
            self._requeue(cursor, job_id, delay, f"Something went wrong, trying again in {delay:.0f} s")
            return True
        cursor.execute(
            "UPDATE jobs SET state = 'failed', lease_until = NULL, finished_at = now(),"
            " error_code = %s, error_message = %s WHERE id = %s",
            [error.code, error.message, job_id],
        )
        _append(cursor, job_id, "failed", {"code": error.code, "message": error.message})
        return False

    def _requeue(self, cursor: Cursor, job_id: UUID, delay: float, message: str) -> None:
        row = cursor.execute(
            "UPDATE jobs SET state = 'queued', stage = 'queued', lease_until = NULL,"
            " run_at = now() + %s WHERE id = %s RETURNING progress",
            [timedelta(seconds=delay), job_id],
        ).fetchone()
        _append(cursor, job_id, "progress", {"stage": "queued", "progress": _value(row), "message": message})
        cursor.execute("SELECT pg_notify(%s, '')", [JOBS_CHANNEL])


def _append(cursor: Cursor, job_id: UUID, kind: str, data: dict[str, Any]) -> None:
    cursor.execute("SELECT append_event(%s, %s, %s)", [job_id, kind, Jsonb(data)])


def _value(row: tuple[Any, ...] | None) -> Any:
    if row is None:
        raise LookupError("the statement returned no row")
    return row[0]

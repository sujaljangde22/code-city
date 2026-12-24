"""Every query the API makes."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from uuid import UUID

from psycopg import AsyncConnection
from psycopg.types.json import Jsonb
from psycopg_pool import AsyncConnectionPool

from codecity.server.cities import SUMMARY_COLUMNS, CitySummary, summary
from codecity.server.db import JOBS_CHANNEL
from codecity.server.repo import RepoRef

_SUBMIT_LOCK = 0x636974790002
TERMINAL_EVENTS = frozenset({"done", "failed"})
QUEUED_EVENT = {"stage": "queued", "progress": 0, "message": "Waiting for a worker"}


class Limited(Exception):
    """The submission was refused for now."""

    def __init__(self, message: str, retry_after: int) -> None:
        super().__init__(message)
        self.message = message
        self.retry_after = retry_after


@dataclass(frozen=True, slots=True)
class SubmitLimits:
    burst: int
    per_hour: int
    max_queued: int


@dataclass(frozen=True, slots=True)
class StoredEvent:
    id: int
    type: str
    data: str  # JSON text, passed on as it is


@dataclass(frozen=True, slots=True)
class StreamState:
    finished: bool
    last_event_id: int


@dataclass(frozen=True, slots=True)
class Artifact:
    engine: str
    gzipped: bytes


class Store:
    def __init__(self, pool: AsyncConnectionPool, limits: SubmitLimits) -> None:
        self._pool = pool
        self._limits = limits

    async def ping(self) -> None:
        async with self._pool.connection(timeout=2) as connection:
            await connection.execute("SELECT 1")

    async def submit(self, repo: RepoRef, client: bytes) -> dict[str, Any]:
        """Join the repository's active job, or queue a new one if the limits allow it."""
        async with self._pool.connection() as connection:
            job_id = await _active_job(connection, repo)
            if job_id is None:
                # Charged before the lock, so refused clients do not queue up behind it. Joining is free.
                await self._charge(connection, client)
                await connection.execute("SELECT pg_advisory_xact_lock(%s)", [_SUBMIT_LOCK])
                job_id = await _active_job(connection, repo) or await self._enqueue(connection, repo)
        job = await self.job(job_id)
        if job is None:
            raise LookupError("job vanished right after it was submitted")
        return job

    async def _charge(self, connection: AsyncConnection, client: bytes) -> None:
        parameters = {"client": client, "step": 3600 / self._limits.per_hour, "burst": self._limits.burst}
        cursor = await connection.execute(
            """
            INSERT INTO rate_limits AS r (client, tat)
            VALUES (%(client)s, now() + make_interval(secs => %(step)s))
            ON CONFLICT (client) DO UPDATE
               SET tat = greatest(r.tat, now()) + make_interval(secs => %(step)s)
             WHERE greatest(r.tat, now()) <= now() + make_interval(secs => %(step)s * (%(burst)s - 1))
            RETURNING 1
            """,
            parameters,
        )
        if await cursor.fetchone():
            return
        cursor = await connection.execute(
            "SELECT ceil(extract(epoch FROM tat - now()) - %(step)s * (%(burst)s - 1))::int"
            " FROM rate_limits WHERE client = %(client)s",
            parameters,
        )
        row = await cursor.fetchone()
        raise Limited("Too many repositories submitted. Try again later.", max(1, row[0] if row else 1))

    async def _enqueue(self, connection: AsyncConnection, repo: RepoRef) -> UUID:
        cursor = await connection.execute("SELECT count(*) FROM jobs WHERE state = 'queued'")
        row = await cursor.fetchone()
        if row and row[0] >= self._limits.max_queued:
            raise Limited("The queue is full at the moment. Try again in a minute.", 60)
        cursor = await connection.execute(
            "INSERT INTO jobs (owner, name) VALUES (%s, %s) RETURNING id", [repo.owner, repo.name]
        )
        created = await cursor.fetchone()
        if created is None:
            raise LookupError("INSERT returned no row")
        job_id: UUID = created[0]
        await connection.execute("SELECT append_event(%s, 'progress', %s)", [job_id, Jsonb(QUEUED_EVENT)])
        await connection.execute("SELECT pg_notify(%s, '')", [JOBS_CHANNEL])
        return job_id

    async def job(self, job_id: UUID) -> dict[str, Any] | None:
        row = await self._one(
            "SELECT j.id, j.state, j.stage, j.progress, j.attempt, j.owner, j.name, j.error_code,"  # noqa: S608 - a constant
            f" j.error_message, j.city_id, {SUMMARY_COLUMNS}"
            " FROM jobs j LEFT JOIN cities c ON c.id = j.city_id WHERE j.id = %s",
            [job_id],
        )
        if row is None:
            return None
        id_, state, stage, progress, attempt, owner, name, code, message, city_id, *city = row
        return {
            "id": str(id_),
            "repo": {"owner": owner, "name": name},
            "state": state,
            "stage": stage,
            "progress": round(progress, 3),
            "attempt": attempt,
            "error": {"code": code, "message": message} if code else None,
            "city": summary(tuple(city)) if city_id is not None else None,
        }

    async def stream_state(self, job_id: UUID) -> StreamState | None:
        row = await self._one(
            "SELECT finished_at IS NOT NULL, last_event_id FROM jobs WHERE id = %s", [job_id]
        )
        return StreamState(*row) if row else None

    async def events_after(self, job_id: UUID, after: int, limit: int) -> list[StoredEvent]:
        async with self._pool.connection() as connection:
            cursor = await connection.execute(
                "SELECT id, type, data::text FROM job_events"
                " WHERE job_id = %s AND id > %s ORDER BY id LIMIT %s",
                [job_id, after, limit],
            )
            return [StoredEvent(*row) for row in await cursor.fetchall()]

    async def chunk(self, job_id: UUID, seq: int) -> bytes | None:
        row = await self._one("SELECT data FROM chunks WHERE job_id = %s AND seq = %s", [job_id, seq])
        return row[0] if row else None

    async def cities(self, limit: int) -> list[CitySummary]:
        async with self._pool.connection() as connection:
            cursor = await connection.execute(
                f"SELECT {SUMMARY_COLUMNS} FROM"  # noqa: S608 - a constant
                " (SELECT DISTINCT ON (repo_key) *"
                "    FROM cities ORDER BY repo_key, head_seen_at DESC, id DESC) c"
                " ORDER BY c.head_seen_at DESC LIMIT %s",
                [limit],
            )
            return [summary(row) for row in await cursor.fetchall()]

    async def latest_city(self, repo: RepoRef) -> CitySummary | None:
        row = await self._one(
            f"SELECT {SUMMARY_COLUMNS} FROM cities c WHERE c.repo_key = %s"  # noqa: S608 - a constant
            " ORDER BY c.head_seen_at DESC, c.id DESC LIMIT 1",
            [repo.key],
        )
        return summary(row) if row else None

    async def artifact(self, repo: RepoRef, sha: str, engine: str | None) -> Artifact | None:
        row = await self._one(
            "SELECT engine, artifact FROM cities WHERE repo_key = %s AND sha = %s"
            " AND engine = coalesce(%s, engine) ORDER BY id DESC LIMIT 1",
            [repo.key, sha, engine],
        )
        return Artifact(*row) if row else None

    async def _one(self, query: str, parameters: list[Any]) -> tuple[Any, ...] | None:
        async with self._pool.connection() as connection:
            cursor = await connection.execute(query.encode(), parameters)
            return await cursor.fetchone()


async def _active_job(connection: AsyncConnection, repo: RepoRef) -> UUID | None:
    cursor = await connection.execute(
        "SELECT id FROM jobs WHERE repo_key = %s AND state IN ('queued', 'running')", [repo.key]
    )
    row = await cursor.fetchone()
    return row[0] if row else None

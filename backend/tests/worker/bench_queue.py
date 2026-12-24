"""Claim throughput under contention, on synthetic jobs in a schema of its own.

    docker compose exec -T worker python - < backend/tests/worker/bench_queue.py

Runs the real JobQueue against the real, durable database of the stack. Every claimer is a
thread with its own connection, all in one Python process, which is part of what is measured.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable

import psycopg
from psycopg.conninfo import make_conninfo
from psycopg_pool import ConnectionPool

from codecity.engine.model import AnalysisError
from codecity.server.config import DatabaseSettings, load
from codecity.server.migrate import bundled
from codecity.worker.queue import Claim, JobQueue, RetryPolicy

JOBS = 3000
ERROR = AnalysisError("internal", "synthetic")


def measure(url: str, claimers: int, work: Callable[[JobQueue, Claim], None]) -> float:
    with psycopg.connect(url, autocommit=True) as connection:
        connection.execute("TRUNCATE jobs CASCADE")
        connection.execute(
            "INSERT INTO jobs (owner, name) SELECT 'synthetic', i::text FROM generate_series(1, %s) i", [JOBS]
        )
        connection.execute("ANALYZE jobs")
    claimed: list[object] = []
    with ConnectionPool(url, min_size=claimers, max_size=claimers) as pool:
        pool.wait()
        queue = JobQueue(pool, worker="bench", lease_seconds=60, retry=RetryPolicy(1, 0))
        start = threading.Barrier(claimers + 1)

        def drain() -> None:
            start.wait()
            while claim := queue.claim():
                claimed.append(claim.job_id)
                work(queue, claim)

        threads = [threading.Thread(target=drain) for _ in range(claimers)]
        for thread in threads:
            thread.start()
        start.wait()
        began = time.monotonic()
        for thread in threads:
            thread.join()
        seconds = time.monotonic() - began
    if len(claimed) != JOBS or len(set(claimed)) != JOBS:
        raise SystemExit("a job was lost or claimed twice")
    return JOBS / seconds


def main() -> None:
    base = load(DatabaseSettings).database_url.get_secret_value()
    url = make_conninfo(base, options="-c search_path=bench")
    with psycopg.connect(base, autocommit=True) as connection:
        connection.execute("DROP SCHEMA IF EXISTS bench CASCADE; CREATE SCHEMA bench")
        try:
            with psycopg.connect(url, autocommit=True) as inside:
                for migration in bundled():
                    inside.execute(migration.sql.encode())
            print(f"{JOBS} synthetic jobs; claims per second, each claimed exactly once")
            print("claimers   claim only   claim + progress + end")
            for claimers in (1, 4, 16, 32):
                only = measure(url, claimers, lambda queue, claim: None)

                def whole(queue: JobQueue, claim: Claim) -> None:
                    queue.progress(claim, "parse", 0.5, "synthetic")
                    queue.fail(claim, ERROR)

                print(f"{claimers:8}{only:13.0f}{measure(url, claimers, whole):25.0f}")
        finally:
            connection.execute("DROP SCHEMA bench CASCADE")


if __name__ == "__main__":
    main()

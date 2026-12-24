"""The worker process: one job at a time. Run more workers for more jobs."""

from __future__ import annotations

import logging
import os
import select
import signal
import socket
import time
from collections.abc import Callable, Sequence
from contextlib import suppress
from datetime import timedelta
from pathlib import Path

import psycopg
from psycopg_pool import ConnectionPool, PoolTimeout

from codecity.server import logs
from codecity.server.config import load
from codecity.server.db import JOBS_CHANNEL, conninfo
from codecity.server.repo import RepoRef
from codecity.worker import landlock
from codecity.worker.analysis import ENGINE_COMMAND, AnalysisLimits
from codecity.worker.config import MIB, WorkerSettings
from codecity.worker.errors import ShuttingDown
from codecity.worker.hardening import adopt_orphans, hide_from_children
from codecity.worker.lease import Lease
from codecity.worker.queue import JobQueue, Retention, RetryPolicy
from codecity.worker.remote import CloneLimits, Remote, github
from codecity.worker.runner import JobLimits, JobRunner

_log = logging.getLogger("codecity.worker")
_CLEAN_SECONDS = 60.0
_RECOVERY_SECONDS = 3.0


class StopSignal:
    """Set by SIGTERM. Has a file descriptor, so waiting for a notification ends at once."""

    def __init__(self) -> None:
        self._reader, self._writer = os.pipe()
        self.is_set = False

    def set(self) -> None:
        if not self.is_set:
            self.is_set = True
            os.write(self._writer, b"x")

    def wait(self, seconds: float, *descriptors: int) -> None:
        """Until stopped, until a descriptor can be read, or until the time is up."""
        select.select([self._reader, *descriptors], [], [], seconds)


class Pulse:
    """Shows the health check that the main thread is moving."""

    def __init__(self, path: Path | None) -> None:
        self._path = path
        self._next = 0.0

    def beat(self) -> None:
        if self._path and time.monotonic() >= self._next:
            self._path.touch()
            self._next = time.monotonic() + 1


class Every:
    def __init__(self, seconds: float, action: Callable[[], None]) -> None:
        self._seconds = seconds
        self._action = action
        self._next = 0.0

    def run_if_due(self) -> None:
        if time.monotonic() >= self._next:
            self._next = time.monotonic() + self._seconds
            self._action()


class Worker:
    def __init__(
        self, settings: WorkerSettings, queue: JobQueue, runner: JobRunner, database: str, stop: StopSignal
    ) -> None:
        self._settings = settings
        self._queue = queue
        self._runner = runner
        self._database = database
        self._stop = stop
        self._pulse = Pulse(settings.pulse_file)
        self._keep = Retention(
            chunks=timedelta(hours=settings.keep_chunks_hours),
            jobs=timedelta(days=settings.keep_jobs_days),
            superseded_cities=timedelta(days=settings.keep_old_cities_days),
            chunk_bytes=settings.max_chunks_mib * MIB,
            city_bytes=settings.max_cities_mib * MIB,
        )
        self._chores = [Every(settings.lease_seconds / 3, self._reap), Every(_CLEAN_SECONDS, self._clean)]

    def run(self) -> None:
        while not self._stop.is_set:
            try:
                self._serve()
            except (psycopg.OperationalError, PoolTimeout) as exc:
                logs.event(_log, "database_lost", level=logging.WARNING, exc=exc)
                self._pulse.beat()
                self._stop.wait(_RECOVERY_SECONDS)

    def _serve(self) -> None:
        with psycopg.connect(self._database, autocommit=True) as listener:
            listener.execute(f"LISTEN {JOBS_CHANNEL}".encode())
            while not self._stop.is_set:
                self._pulse.beat()
                for chore in self._chores:
                    chore.run_if_due()
                if not self._work():
                    # Polling finds jobs whose retry is due, and any whose notification was lost.
                    self._stop.wait(self._settings.poll_seconds, listener.fileno())
                for _ in listener.notifies(timeout=0):
                    pass

    def _work(self) -> bool:
        claim = self._queue.claim()
        if claim is None:
            return False
        logs.event(_log, "job_claimed", job=claim.job_id, attempt=claim.attempt)
        with Lease(self._queue, claim, self._database, self._settings.lease_seconds) as lease:

            def check() -> None:
                self._pulse.beat()
                if self._stop.is_set:
                    raise ShuttingDown
                lease.check()

            self._runner.run(claim, check)
        return True

    def _reap(self) -> None:
        for job_id in self._queue.reap():
            logs.event(_log, "job_reaped", level=logging.WARNING, job=job_id)

    def _clean(self) -> None:
        removed = {what: count for what, count in self._queue.clean(self._keep).items() if count}
        if removed:
            logs.event(_log, "cleaned", removed=removed)


def job_limits(settings: WorkerSettings) -> JobLimits:
    memory = settings.analysis_memory_mib * MIB
    return JobLimits(
        clone=CloneLimits(
            lookup_timeout=settings.lookup_timeout,
            clone_timeout=settings.clone_timeout,
            max_bytes=settings.max_clone_mib * MIB,
            memory_bytes=memory,
        ),
        analysis=AnalysisLimits(
            timeout=settings.analysis_timeout,
            memory_bytes=memory,
            parse_workers=settings.parse_workers,
            max_commits=settings.max_commits,
            max_files=settings.max_files,
        ),
    )


def serve(
    settings: WorkerSettings,
    *,
    resolve: Callable[[RepoRef], Remote] = github,
    command: Sequence[str] = ENGINE_COMMAND,
) -> None:
    """Work until SIGTERM. Only tests pass another `resolve` or `command`."""
    logs.configure(settings.log_level)
    hide_from_children()
    adopt_orphans()
    stop = StopSignal()
    for number in (signal.SIGTERM, signal.SIGINT):
        signal.signal(number, lambda *_: stop.set())

    database = conninfo(settings.database_url.get_secret_value(), "codecity-worker")
    name = f"{socket.gethostname()}:{os.getpid()}"
    retry = RetryPolicy(settings.max_failures, settings.backoff_seconds)
    with ConnectionPool(
        database, min_size=1, max_size=2, timeout=10, name="worker", check=ConnectionPool.check_connection
    ) as pool:
        queue = JobQueue(pool, worker=name, lease_seconds=settings.lease_seconds, retry=retry)
        runner = JobRunner(
            queue, job_limits(settings), settings.scratch_dir, resolve=resolve, command=command
        )
        logs.event(_log, "worker_started", landlock_abi=landlock.abi())
        Worker(settings, queue, runner, database, stop).run()
    with suppress(FileNotFoundError):
        if settings.pulse_file:
            settings.pulse_file.unlink()
    logs.event(_log, "worker_stopped")


def main() -> None:
    serve(load(WorkerSettings))


if __name__ == "__main__":
    main()

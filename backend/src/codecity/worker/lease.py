"""Keeps a claim alive from a thread of its own, and says when it is gone."""

from __future__ import annotations

import logging
import threading
import time
from types import TracebackType
from typing import Self

import psycopg

from codecity.server import logs
from codecity.worker.errors import LeaseLost
from codecity.worker.queue import Claim, JobQueue

_log = logging.getLogger("codecity.lease")


class Lease:
    def __init__(self, queue: JobQueue, claim: Claim, conninfo: str, seconds: float) -> None:
        self._queue = queue
        self._claim = claim
        self._conninfo = conninfo
        self._seconds = seconds
        self._valid_until = time.monotonic() + seconds
        self._stopped = threading.Event()
        self._lost = threading.Event()
        self._thread = threading.Thread(target=self._run, name="lease", daemon=True)

    def __enter__(self) -> Self:
        self._thread.start()
        return self

    def __exit__(
        self, kind: type[BaseException] | None, value: BaseException | None, trace: TracebackType | None
    ) -> None:
        self._stopped.set()
        self._thread.join()

    def check(self) -> None:
        # Time is judged here as well: the thread may hang in a dead connection.
        if self._lost.is_set() or time.monotonic() > self._valid_until:
            raise LeaseLost

    def _run(self) -> None:
        connection: psycopg.Connection | None = None
        try:
            while not self._stopped.wait(self._seconds / 3):
                asked = time.monotonic()
                try:
                    if connection is None or connection.closed:
                        connection = psycopg.connect(self._conninfo, autocommit=True)
                    self._queue.extend_lease(connection, self._claim)
                    self._valid_until = asked + self._seconds
                except LeaseLost:
                    self._lost.set()
                    return
                except psycopg.Error as exc:
                    logs.event(
                        _log, "heartbeat_failed", level=logging.WARNING, exc=exc, job=self._claim.job_id
                    )
        finally:
            if connection:
                connection.close()

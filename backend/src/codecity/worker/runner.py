"""Takes one claimed job from HEAD lookup to a published city."""

from __future__ import annotations

import contextlib
import gzip
import logging
import tempfile
import time
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import psycopg

from codecity import __version__
from codecity.engine.model import AnalysisError, ChunkEvent, ProgressEvent
from codecity.server import logs
from codecity.server.repo import RepoRef
from codecity.worker.analysis import ENGINE_COMMAND, AnalysisLimits, ChildFailure, analyse
from codecity.worker.errors import LeaseLost, ShuttingDown
from codecity.worker.queue import Claim, JobQueue, NewCity
from codecity.worker.remote import CloneLimits, GitRemote, Remote, github

_log = logging.getLogger("codecity.job")
_GZIP_LEVEL = 6
_CLONE_SHARE = 0.2  # of the progress bar
_PROGRESS_INTERVAL = 0.25


@dataclass(frozen=True, slots=True)
class JobLimits:
    clone: CloneLimits
    analysis: AnalysisLimits


@dataclass(slots=True)
class _Report:
    """What the log says about a job. No repository name: account names are personal data."""

    ms: dict[str, int] = field(default_factory=dict)
    fields: dict[str, Any] = field(default_factory=dict)

    @contextmanager
    def stage(self, name: str) -> Iterator[None]:
        started = time.monotonic()
        try:
            yield
        finally:
            self.ms[name] = round((time.monotonic() - started) * 1000)


class JobRunner:
    """`resolve` and `command` are replaced by tests; no setting reaches them."""

    def __init__(
        self,
        queue: JobQueue,
        limits: JobLimits,
        scratch: Path,
        *,
        resolve: Callable[[RepoRef], Remote] = github,
        command: Sequence[str] = ENGINE_COMMAND,
        engine_version: str = __version__,
    ) -> None:
        self._queue = queue
        self._limits = limits
        self._scratch = scratch
        self._resolve = resolve
        self._command = command
        self._engine_version = engine_version

    def run(self, claim: Claim, check: Callable[[], None]) -> None:
        """Never raises for anything the repository can cause. `check` raises Interrupted."""
        report = _Report()
        started = time.monotonic()
        outcome = "succeeded"
        try:
            with tempfile.TemporaryDirectory(
                prefix="job-", dir=self._scratch, ignore_cleanup_errors=True
            ) as work:
                self._build(claim, Path(work), check, report)
        except LeaseLost:
            outcome = "lease_lost"
        except ShuttingDown:
            outcome = "handed_back"
            with contextlib.suppress(LeaseLost):
                self._queue.release(claim)
        except (AnalysisError, ChildFailure) as exc:
            error = exc.error if isinstance(exc, ChildFailure) else exc
            report.fields["code"] = error.code
            if isinstance(exc, ChildFailure):
                report.fields["reason"] = exc.reason
            outcome = self._fail(claim, error)
        except psycopg.OperationalError:
            raise  # nothing can be written now; the lease runs out and the job is retried
        except Exception as exc:
            report.fields |= {"code": "internal", "reason": logs.describe(exc)}
            outcome = self._fail(claim, AnalysisError("internal", "The analysis failed on this repository."))
        report.ms["total"] = round((time.monotonic() - started) * 1000)
        logs.event(
            _log,
            "job_ended",
            job=claim.job_id,
            attempt=claim.attempt,
            outcome=outcome,
            ms=report.ms,
            **report.fields,
        )

    def _fail(self, claim: Claim, error: AnalysisError) -> str:
        try:
            return "will_retry" if self._queue.fail(claim, error) else "failed"
        except LeaseLost:
            return "lease_lost"

    def _build(self, claim: Claim, work: Path, check: Callable[[], None], report: _Report) -> None:
        progress = _Progress(self._queue, claim)
        remote = self._resolve(claim.repo)
        git = GitRemote(work, self._limits.clone, check)

        progress.send("clone", 0.0, "Looking up the repository")
        with report.stage("lookup"):
            published = git.head(remote)
        if self._queue.finish_from_cache(claim, published, self._engine_version):
            report.fields["cached"] = True
            return

        git_dir = work / "repo.git"
        with report.stage("clone"):
            report.fields["clone_bytes"] = git.clone(
                remote, git_dir, lambda share, message: progress.send("clone", share * _CLONE_SHARE, message)
            )
        # The branch may have moved since the lookup; what was cloned is what gets analysed.
        sha = git.cloned_head(remote, git_dir)

        def on_event(event: ProgressEvent | ChunkEvent) -> None:
            if isinstance(event, ChunkEvent):
                self._queue.add_chunk(
                    claim, event.kind, event.district, gzip.compress(event.data, _GZIP_LEVEL)
                )
            else:
                share = _CLONE_SHARE + event.fraction * (1 - _CLONE_SHARE)
                progress.send(event.stage, min(share, 0.999), event.message)

        with report.stage("analysis"):
            result = analyse(
                git_dir, claim.repo, sha, workdir=work, limits=self._limits.analysis,
                check=check, on_event=on_event, command=self._command,
            )  # fmt: skip
        with report.stage("publish"):
            city = NewCity(
                sha=sha,
                engine=self._engine_version,
                gzipped=gzip.compress(result.artifact, _GZIP_LEVEL),
                raw_bytes=len(result.artifact),
                files=result.files,
                commits=result.commits,
                first_commit=result.first_commit,
                last_commit=result.last_commit,
            )
            self._queue.finish(claim, city)
        report.fields |= {"files": city.files, "commits": city.commits, "city_bytes": len(city.gzipped)}


class _Progress:
    """Every new stage is reported at once; within a stage only a few times a second."""

    def __init__(self, queue: JobQueue, claim: Claim) -> None:
        self._queue = queue
        self._claim = claim
        self._stage = ""
        self._next = 0.0

    def send(self, stage: str, progress: float, message: str) -> None:
        now = time.monotonic()
        if stage == self._stage and now < self._next:
            return
        self._stage, self._next = stage, now + _PROGRESS_INTERVAL
        self._queue.progress(self._claim, stage, round(progress, 3), message)

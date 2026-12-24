"""The worker's side of the analysis child."""

from __future__ import annotations

import os
import signal
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path

from codecity.engine.model import AnalysisError, ChunkEvent, ProgressEvent
from codecity.server.repo import RepoRef
from codecity.worker.child import Task
from codecity.worker.process import ProcessTimeout, supervise
from codecity.worker.protocol import Decoder, Failed, Finished, ProtocolError
from codecity.worker.sandbox import Policy

ENGINE_COMMAND = (sys.executable, "-I", "-m", "codecity.worker.child")
_WRITABLE_BYTES = 256 * 1024 * 1024  # temporary files of the engine


@dataclass(frozen=True, slots=True)
class AnalysisLimits:
    timeout: float
    memory_bytes: int
    parse_workers: int
    max_commits: int
    max_files: int


class ChildFailure(Exception):
    """The child failed in a way that is our problem. `reason` is for the log."""

    def __init__(self, error: AnalysisError, reason: str) -> None:
        super().__init__(reason)
        self.error = error
        self.reason = reason


def analyse(
    git_dir: Path,
    repo: RepoRef,
    head: str,
    *,
    workdir: Path,
    limits: AnalysisLimits,
    check: Callable[[], None],
    on_event: Callable[[ProgressEvent | ChunkEvent], None],
    command: Sequence[str] = ENGINE_COMMAND,
) -> Finished:
    temporary = workdir / "tmp"
    temporary.mkdir()
    policy = Policy(
        memory_bytes=limits.memory_bytes,
        cpu_seconds=int(limits.timeout) + 5,
        file_bytes=_WRITABLE_BYTES,
        read=(str(git_dir),),
        write=(str(temporary),),
    )
    task = Task(
        git_dir=str(git_dir),
        owner=repo.owner,
        name=repo.name,
        max_commits=limits.max_commits,
        max_files=limits.max_files,
        parse_workers=limits.parse_workers,
        policy=policy,
    )
    decoder = Decoder(owner=repo.owner, name=repo.name, head=head)
    outcome: Finished | Failed | None = None

    def receive(data: bytes) -> None:
        nonlocal outcome
        for message in decoder.feed(data):
            if isinstance(message, Finished | Failed):
                outcome = message
            else:
                on_event(message)

    try:
        code = supervise(
            [*command, task.dump()],
            env=_environment(temporary),
            cwd=temporary,
            timeout=limits.timeout,
            check=check,
            stdout=receive,
        )
    except ProcessTimeout:
        raise _took_too_long(limits) from None
    except ProtocolError as exc:
        raise _internal(f"protocol: {exc}") from None
    if isinstance(outcome, Finished):
        return outcome
    if isinstance(outcome, Failed):
        if outcome.place:
            raise ChildFailure(outcome.error, outcome.place)
        raise outcome.error
    if code == -signal.SIGXCPU:
        raise _took_too_long(limits)
    if code == -signal.SIGKILL:  # not by us, so by the kernel
        message = "The analysis was stopped, most likely because it ran out of memory."
        raise ChildFailure(AnalysisError("internal", message), "killed by the system")
    raise _internal(f"exit status {code}, {'cut off' if decoder.truncated else 'no result'}")


def _environment(temporary: Path) -> dict[str, str]:
    """Everything the engine gets to see. Above all not the database URL."""
    return {
        "PATH": os.environ.get("PATH", os.defpath),
        "HOME": str(temporary),
        "TMPDIR": str(temporary),
        "LC_ALL": "C.UTF-8",
        # One thread per process: each of its threads would reserve address space against RLIMIT_AS.
        "OPENBLAS_NUM_THREADS": "1",
    }


def _took_too_long(limits: AnalysisLimits) -> AnalysisError:
    limit = f"{limits.timeout:.0f} seconds" if limits.timeout < 120 else f"{limits.timeout / 60:.0f} minutes"
    return AnalysisError("timeout", f"The analysis did not finish within {limit}.")


def _internal(reason: str) -> ChildFailure:
    return ChildFailure(AnalysisError("internal", "The analysis failed on this repository."), reason)

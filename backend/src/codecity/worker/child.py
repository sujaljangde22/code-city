"""The process that runs the engine. It holds no secret, and after `sandbox.apply` it can
read one clone, write one empty directory, and reach no network."""

from __future__ import annotations

import json
import os
import re
import sys
import threading
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import BinaryIO, Protocol

from codecity.engine.git import GitError
from codecity.engine.model import AnalysisError, AnalyzeOptions, ChunkEvent, Event, OnEvent, Predictor
from codecity.server.logs import describe
from codecity.worker import protocol, sandbox

# "Out of memory, malloc failed", "inflate: out of memory", "mmap failed: Cannot allocate memory"
_NO_MEMORY = re.compile("out of memory|cannot allocate memory", re.IGNORECASE)


class Analyze(Protocol):
    def __call__(
        self,
        git_dir: Path,
        *,
        owner: str,
        name: str,
        options: AnalyzeOptions,
        on_event: OnEvent | None,
        predictor: Predictor | None,
    ) -> bytes: ...


@dataclass(frozen=True, slots=True)
class Task:
    git_dir: str
    owner: str
    name: str
    max_commits: int
    max_files: int
    parse_workers: int
    policy: sandbox.Policy

    def dump(self) -> str:
        return json.dumps(asdict(self))

    @staticmethod
    def parse(text: str) -> Task:
        values = json.loads(text)
        policy = sandbox.Policy.parse(json.dumps(values.pop("policy")))
        return Task(**values, policy=policy)


def _real_engine() -> tuple[Analyze, Predictor]:
    """Imported late: only after the sandbox is closed, and never by tests with their own engine."""
    from codecity.engine.analyze import analyze
    from codecity.ml.predict import load_predictor

    return analyze, load_predictor()


def run(task: Task, stream: BinaryIO, analyze: Analyze | None = None) -> None:
    lock = threading.Lock()

    def send(kind: bytes, payload: bytes) -> None:
        with lock:
            protocol.write_frame(stream, kind, payload)

    def on_event(event: Event) -> None:
        if isinstance(event, ChunkEvent):
            if event.kind == "skeleton":
                send(protocol.SKELETON, event.data)
            else:
                send(protocol.DISTRICT, protocol.district_payload(event))
        else:
            send(protocol.PROGRESS, protocol.progress_payload(event))

    def fail(code: str, message: str, place: str = "") -> None:
        send(protocol.FAILURE, protocol.failure_payload(code, message, place))

    try:
        predictor = None
        if analyze is None:
            analyze, predictor = _real_engine()
        options = AnalyzeOptions(
            max_commits=task.max_commits, max_files=task.max_files, parse_workers=task.parse_workers
        )
        artifact = analyze(
            Path(task.git_dir),
            owner=task.owner,
            name=task.name,
            options=options,
            on_event=on_event,
            predictor=predictor,
        )
    except BrokenPipeError:
        raise  # the worker is gone, so there is nobody to tell
    except Exception as exc:
        # Unexpected errors can quote file contents, so only their type and place are passed on.
        if isinstance(exc, MemoryError) or (isinstance(exc, GitError) and _NO_MEMORY.search(exc.message)):
            fail("repo_too_large", "Analysing this repository needs more memory than allowed.")
        elif isinstance(exc, AnalysisError) and exc.code != "internal":
            fail(exc.code, exc.message)
        else:
            fail("internal", "The analysis failed on this repository.", describe(exc))
    else:
        send(protocol.RESULT, artifact)


def main(analyze: Analyze | None = None) -> None:
    # The pipe to the worker moves away from stdout, so a stray print cannot corrupt it.
    channel = os.dup(1)
    os.dup2(os.open(os.devnull, os.O_WRONLY), 1)
    task = Task.parse(sys.argv[-1])
    sandbox.apply(task.policy)
    with os.fdopen(channel, "wb") as stream:
        run(task, stream, analyze)


if __name__ == "__main__":
    main()

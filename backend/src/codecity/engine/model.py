"""Types shared by the engine, the worker and the ML pipeline."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from enum import IntEnum
from typing import Any, Literal, Protocol

NONE = 0xFFFFFFFF


class Lang(IntEnum):
    OTHER = 0
    PYTHON = 1
    JAVASCRIPT = 2
    TYPESCRIPT = 3
    JSX = 4
    TSX = 5
    C = 6
    GO = 7
    RUST = 8
    JVM = 9
    RUBY = 10
    PHP = 11
    SHELL = 12
    HTML = 13
    CSS = 14
    DOCS = 15
    CONFIG = 16

    @property
    def parsed(self) -> bool:
        return 1 <= self <= 5


class FileFlag(IntEnum):
    ALIVE = 1
    TEST = 2
    PARSED = 4
    PARSE_ERRORS = 8


@dataclass(slots=True)
class FileChange:
    """One path touched by one commit, already resolved to a file identity."""

    file_id: int
    status: Literal["A", "M", "D", "R"]
    path: str
    old_path: str | None
    blob: str | None  # blob after the change; None when deleted
    added: int
    deleted: int
    binary: bool = False


@dataclass(slots=True)
class Commit:
    sha: str
    time: int  # committer time, unix seconds
    author: int  # index into History.authors
    subject: str
    is_fix: bool
    mainline_index: int  # the first-parent commit that brought this one in
    is_merge: bool
    changes: list[FileChange]


@dataclass(slots=True)
class FileIdentity:
    """A file followed through renames. `paths` holds (mainline_index, path) in order."""

    id: int
    paths: list[tuple[int, str]]

    @property
    def path(self) -> str:
        return self.paths[-1][1]


@dataclass(slots=True)
class History:
    """History reachable from one revision. Nothing after that revision is visible,
    which is what makes `read_history(repo, rev=cutoff)` safe for training features."""

    head: str
    branch: str
    mainline: list[Commit]  # first-parent, oldest first; changes are diffs to the first parent
    commits: list[Commit]  # every non-merge commit, ordered by mainline_index then topology
    files: list[FileIdentity]
    authors: list[str]  # display names, never emails
    warnings: list[str] = field(default_factory=list)


@dataclass(slots=True, frozen=True)
class AnalyzeOptions:
    max_snapshots: int = 120
    max_commits: int = 150_000
    max_files: int = 20_000
    max_blob_bytes: int = 1_000_000  # larger files count lines but are not parsed
    coupling_max_files: int = 30
    coupling_min_together: int = 5
    coupling_min_strength: float = 0.3
    parse_workers: int = 0  # 0 = pick from cpu count


Stage = Literal["clone", "history", "sizes", "parse", "coupling", "predict", "encode"]


@dataclass(slots=True, frozen=True)
class ProgressEvent:
    stage: Stage
    fraction: float  # of the whole analysis, 0..1, never decreasing
    message: str


@dataclass(slots=True, frozen=True)
class ChunkEvent:
    kind: Literal["skeleton", "district"]
    district: int | None
    data: bytes  # a partial CCTY container


Event = ProgressEvent | ChunkEvent
OnEvent = Callable[[Event], None]


@dataclass(slots=True, frozen=True)
class FileFacts:
    """What is known about one live text file at History.head. Training and serving both
    get features from here and from History, so the two cannot drift apart."""

    file_id: int
    path: str
    lang: Lang
    is_test: bool
    bytes: int
    loc: int
    complexity: int
    functions: int
    fan_in: int  # files importing this one
    fan_out: int  # files this one imports
    coupled: int  # co-change partners above the coupling thresholds


@dataclass(slots=True, frozen=True)
class Prediction:
    scores: dict[int, float]  # by file_id; files left out are written as NaN
    meta: dict[str, Any]  # goes to META.prediction


class Predictor(Protocol):
    def __call__(self, history: History, facts: list[FileFacts]) -> Prediction: ...


class AnalysisError(Exception):
    """An expected failure with a stable code; see the `failed` event in docs/API.md."""

    def __init__(self, code: str, message: str, *, retryable: bool = False) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = retryable

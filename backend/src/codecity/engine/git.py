"""The only place that starts git.

Repositories are hostile input. Every call uses an argument list (never a shell), an environment
built from scratch, and options that switch off everything a repository or a user configuration
could use to run code, reach the network or change the output: hooks, fsmonitor, external diff and
textconv drivers, replace refs, grafts, lazy fetching and gitattributes.
"""

from __future__ import annotations

import itertools
import os
import subprocess
import tempfile
from collections import deque
from collections.abc import Iterable, Iterator, Sequence
from contextlib import contextmanager
from pathlib import Path
from types import TracebackType
from typing import IO, Literal, NamedTuple, Self

from codecity.engine.model import AnalysisError

_EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
_CHUNK = 1 << 18
_MAX_DIFF_BYTES = 16 << 20
_RENAME_LIMIT = 1000

_ENVIRONMENT = {
    "GIT_CONFIG_NOSYSTEM": "1",
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_ATTR_NOSYSTEM": "1",
    # Attributes can mark any file as binary. Reading them from HEAD would also leak the future
    # into the history of an older revision, so they come from the empty tree.
    "GIT_ATTR_SOURCE": _EMPTY_TREE,
    "GIT_TERMINAL_PROMPT": "0",
    "GIT_NO_REPLACE_OBJECTS": "1",
    "GIT_NO_LAZY_FETCH": "1",
    "GIT_GRAFT_FILE": os.devnull,
    "GIT_OPTIONAL_LOCKS": "0",
    "LC_ALL": "C",
}
_INHERITED = ("PATH", "TMPDIR", "DEVELOPER_DIR")
_CONFIG = (
    "core.hooksPath=/dev/null",
    "core.fsmonitor=false",
    "core.attributesFile=/dev/null",
    # Above this size git treats a file as binary instead of diffing it in memory.
    f"core.bigFileThreshold={_MAX_DIFF_BYTES}",
    "protocol.allow=never",
    "mailmap.file=/dev/null",
)
_DIFF_OPTIONS = (
    "-r", "-z", "--root", "--raw", "--no-abbrev", "--numstat",
    "-M", f"-l{_RENAME_LIMIT}", "--no-ext-diff", "--no-textconv",
)  # fmt: skip
_SKIPPED_MODES = frozenset({"000000", "120000", "160000"})  # absent, symlink, submodule


class GitError(AnalysisError):
    def __init__(self, message: str) -> None:
        super().__init__("internal", message)


class LogRecord(NamedTuple):
    sha: str
    parents: tuple[str, ...]
    time: int
    author_name: str
    author_email: str
    message: str


class TreeChange(NamedTuple):
    """One regular file that differs between two trees. `path` is the old path for deletions."""

    status: Literal["A", "M", "D", "R"]
    path: str
    old_path: str | None
    blob: str | None
    added: int
    deleted: int
    binary: bool


class Blob(NamedTuple):
    sha: str
    size: int
    lines: int
    data: bytes | None  # None when larger than the reader's limit


def count_lines(data: bytes) -> int:
    """Lines as git counts them: a last line without a newline is still a line."""
    return data.count(b"\n") + (not data.endswith(b"\n") and bool(data))


class GitRepo:
    def __init__(self, git_dir: Path) -> None:
        self.git_dir = Path(git_dir).resolve()

    def resolve(self, rev: str = "HEAD") -> str:
        """The commit a revision points to. HEAD without a commit means an empty repository."""
        try:
            return self._output("rev-parse", "--verify", "--quiet", "--end-of-options", f"{rev}^{{commit}}")
        except GitError:
            if rev == "HEAD" and self.git_dir.is_dir():
                raise AnalysisError("empty_repo", "The repository has no commits.") from None
            raise GitError(f"Cannot resolve revision {rev!r}.") from None

    def branch(self) -> str:
        """Name of the default branch, or "" when HEAD is detached."""
        try:
            return self._output("symbolic-ref", "--quiet", "--short", "HEAD")
        except GitError:
            return ""

    def count_commits(self, head: str) -> int:
        return int(self._output("rev-list", "--count", "--end-of-options", head))

    def log(self, head: str) -> Iterator[LogRecord]:
        """Every commit reachable from `head`, children before parents.

        Names and emails follow the .mailmap at `head`, not the one at HEAD.
        """
        fields = "%x00".join(("%H", "%P", "%ct", "%aN", "%aE", "%B"))
        arguments = ("log", "-z", "--topo-order", "--encoding=UTF-8", f"--format=tformat:{fields}")
        tokens = self._tokens(*arguments, "--end-of-options", head, config=(f"mailmap.blob={head}:.mailmap",))
        for sha, parents, time, name, email, message in itertools.batched(tokens, 6):
            yield LogRecord(
                sha.decode("ascii"),
                tuple(parents.decode("ascii").split()),
                int(time),
                name.decode("utf-8", "replace"),
                email.decode("utf-8", "replace"),
                message.decode("utf-8", "replace"),
            )

    def diffs(self, pairs: Sequence[tuple[str, str | None]]) -> list[list[TreeChange]]:
        """For each (commit, parent) the changed regular files; parent None compares with nothing."""
        with tempfile.TemporaryFile() as requests:
            requests.writelines(f"{c} {p}\n".encode() if p else f"{c}\n".encode() for c, p in pairs)
            requests.seek(0)
            tokens = self._tokens("diff-tree", "--stdin", *_DIFF_OPTIONS, stdin=requests)
            found = dict(_parse_diffs(tokens))
        # diff-tree prints nothing at all for a commit without changes.
        return [found.get(commit, []) for commit, _ in pairs]

    def sizes(self, shas: Iterable[str]) -> dict[str, int]:
        """Blob sizes in bytes, without reading any content."""
        with tempfile.TemporaryFile() as requests:
            requests.writelines(f"{sha}\n".encode("ascii") for sha in shas)
            requests.seek(0)
            arguments = ("cat-file", "--batch-check=%(objectname) %(objectsize)", "--buffer")
            with self._spawn(arguments, stdin=requests) as output:
                sizes = {}
                for line in output:
                    sha, _, size = line.decode("ascii").strip().partition(" ")
                    if not size.isdigit():
                        raise GitError(f"Object {sha} is missing.")
                    sizes[sha] = int(size)
                return sizes

    def blobs(self, *, max_bytes: int) -> BlobReader:
        return BlobReader(self, max_bytes=max_bytes)

    def command(self, *arguments: str, config: Sequence[str] = ()) -> list[str]:
        settings = [part for item in (*_CONFIG, *config) for part in ("-c", item)]
        return ["git", "--no-pager", f"--git-dir={self.git_dir}", *settings, *arguments]

    @staticmethod
    def environment() -> dict[str, str]:
        return {name: os.environ[name] for name in _INHERITED if name in os.environ} | _ENVIRONMENT

    def _output(self, *arguments: str) -> str:
        with self._spawn(arguments) as output:
            return output.read().decode("utf-8", "surrogateescape").strip()

    def _tokens(
        self, *arguments: str, config: Sequence[str] = (), stdin: IO[bytes] | None = None
    ) -> Iterator[bytes]:
        """NUL-terminated output, one item at a time, never held in memory as a whole."""
        with self._spawn(arguments, config=config, stdin=stdin) as output:
            rest = b""
            while chunk := output.read(_CHUNK):
                *complete, rest = (rest + chunk).split(b"\0")
                yield from complete
            if rest:
                raise GitError(f"git {arguments[0]} ended in the middle of a record.")

    @contextmanager
    def _spawn(
        self, arguments: Sequence[str], *, config: Sequence[str] = (), stdin: IO[bytes] | None = None
    ) -> Iterator[IO[bytes]]:
        with (
            tempfile.TemporaryFile() as errors,
            subprocess.Popen(
                self.command(*arguments, config=config),
                stdin=stdin or subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=errors,
                env=self.environment(),
                cwd=self.git_dir if self.git_dir.is_dir() else None,
            ) as process,
        ):
            assert process.stdout is not None
            try:
                yield process.stdout
            except BaseException:
                process.kill()
                raise
            if process.wait() != 0:
                errors.seek(0)
                detail = errors.read(500).decode("utf-8", "replace").strip()
                raise GitError(f"git {arguments[0]} failed: {detail or process.returncode}")


class BlobReader:
    """Reads blobs through one long-lived `git cat-file --batch` process."""

    # Requests in flight must fit in the pipe, or both sides would wait for each other.
    _WINDOW = 128

    def __init__(self, repo: GitRepo, *, max_bytes: int) -> None:
        self._max_bytes = max_bytes
        self._process = subprocess.Popen(
            repo.command("cat-file", "--batch=%(objectname) %(objecttype) %(objectsize)"),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env=repo.environment(),
            cwd=repo.git_dir,
        )

    def read(self, shas: Iterable[str]) -> Iterator[Blob]:
        """Blobs in the order asked for. Consume the iterator fully before calling again."""
        assert self._process.stdin is not None
        waiting: deque[str] = deque()
        requests = iter(shas)
        while True:
            batch = list(itertools.islice(requests, self._WINDOW - len(waiting)))
            if batch:
                self._process.stdin.write("".join(f"{sha}\n" for sha in batch).encode("ascii"))
                self._process.stdin.flush()
                waiting.extend(batch)
            if not waiting:
                return
            for _ in range(max(1, len(waiting) // 2)):
                yield self._receive(waiting.popleft())

    def _receive(self, sha: str) -> Blob:
        output = self._process.stdout
        assert output is not None
        header = output.readline().decode("ascii", "replace").split()
        if len(header) != 3 or header[1] != "blob":
            raise GitError(f"Blob {sha} is missing or not a blob.")
        size = int(header[2])
        if size <= self._max_bytes:
            data = output.read(size)
            if len(data) != size:
                raise GitError(f"Blob {sha} is truncated.")
            blob = Blob(sha, size, count_lines(data), data)
        else:
            blob = Blob(sha, size, self._skip(output, size), None)
        output.read(1)
        return blob

    @staticmethod
    def _skip(output: IO[bytes], size: int) -> int:
        newlines, last = 0, b""
        while size:
            chunk = output.read(min(size, _CHUNK))
            if not chunk:
                raise GitError("cat-file ended early.")
            newlines += chunk.count(b"\n")
            size -= len(chunk)
            last = chunk[-1:]
        return newlines + (last != b"\n")

    def close(self) -> None:
        for pipe in (self._process.stdin, self._process.stdout):
            if pipe is not None:
                pipe.close()
        self._process.terminate()
        self._process.wait()

    def __enter__(self) -> Self:
        return self

    def __exit__(
        self, kind: type[BaseException] | None, error: BaseException | None, trace: TracebackType | None
    ) -> None:
        self.close()


class _RawEntry(NamedTuple):
    had: bool
    has: bool
    blob: str
    old_path: str
    path: str


def _parse_diffs(tokens: Iterator[bytes]) -> Iterator[tuple[str, list[TreeChange]]]:
    commit: str | None = None
    entries: list[_RawEntry] = []
    stats: dict[str, tuple[bytes, bytes]] = {}
    for token in tokens:
        if token.startswith(b":"):
            old_mode, mode, _, blob, status = token[1:].decode("ascii").split(" ")
            old_path = path = _decode_path(next(tokens))
            if status[0] == "R":
                path = _decode_path(next(tokens))
            entries.append(
                _RawEntry(old_mode not in _SKIPPED_MODES, mode not in _SKIPPED_MODES, blob, old_path, path)
            )
        elif b"\t" in token:
            added, deleted, name = token.split(b"\t", 2)
            if not name:  # a rename: the two paths follow as separate items
                next(tokens)
                name = next(tokens)
            stats[_decode_path(name)] = (added, deleted)
        else:
            if commit is not None:
                yield commit, _tree_changes(entries, stats)
            commit, entries, stats = token.decode("ascii"), [], {}
    if commit is not None:
        yield commit, _tree_changes(entries, stats)


def _tree_changes(entries: list[_RawEntry], stats: dict[str, tuple[bytes, bytes]]) -> list[TreeChange]:
    changes = []
    for had, has, blob, old_path, path in entries:
        if not had and not has:
            continue
        added, deleted = stats.get(path, (b"0", b"0"))
        binary = added == b"-"
        lines = (0, 0, True) if binary else (int(added), int(deleted), False)
        if had and has:
            renamed = old_path != path
            changes.append(
                TreeChange("R" if renamed else "M", path, old_path if renamed else None, blob, *lines)
            )
        elif has:
            changes.append(TreeChange("A", path, None, blob, *lines))
        else:
            changes.append(TreeChange("D", old_path, None, None, *lines))
    return changes


def _decode_path(raw: bytes) -> str:
    """Lossless, so two different paths never collapse into one."""
    return raw.decode("utf-8", "surrogateescape")

"""The two git commands that touch the network: look up HEAD, and clone.

Git runs with no configuration but ours, no credentials, no hooks, one allowed protocol and
no redirects, inside the sandbox.
"""

from __future__ import annotations

import os
import re
import shutil
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from codecity.engine.model import AnalysisError
from codecity.server.repo import RepoRef
from codecity.worker.errors import network_error
from codecity.worker.process import ProcessTimeout, supervise
from codecity.worker.sandbox import Policy

_MIB = 1024 * 1024
_OUTPUT_LIMIT = 64 * 1024
_STDERR_KEPT = 8 * 1024
_SIZE_CHECK_SECONDS = 0.25
_HTTPS_PORTS = (443, 53)  # 53: DNS over TCP, for long answers

_CONFIG = (
    # A redirect could lead anywhere, and none is needed: GitHub answers git under the old name of a
    # renamed repository directly.
    "http.followRedirects=false",
    "http.lowSpeedLimit=1000",
    "http.lowSpeedTime=20",
    "credential.helper=",
    "core.askPass=",
    "core.hooksPath=/dev/null",
    "core.fsmonitor=false",
    "core.symlinks=false",
    "submodule.recurse=false",
    "gc.auto=0",
    "maintenance.auto=false",
    "pack.threads=2",
    "advice.detachedHead=false",
)

_GONE = re.compile(
    r"could not read (?:Username|Password)|Authentication failed|not found|does not exist"
    r"|does not appear to be a git repository|returned error: (?:401|403|404|410|451)|access .* disabled",
    re.IGNORECASE,
)
_MOVED = re.compile(r"returned error: 30\d|unable to update url base from redirection", re.IGNORECASE)
# RLIMIT_FSIZE stops a pack that outgrows the limit between two size checks; git then cleans up,
# so its last words are the only trace.
_TOO_LARGE = re.compile(r"File too large|out of memory|mmap failed|No space left", re.IGNORECASE)
_PERCENT = re.compile(rb"(Receiving objects|Resolving deltas): +(\d{1,3})%")
_HEAD = re.compile(r"([0-9a-f]{40})\tHEAD")


@dataclass(frozen=True, slots=True)
class Remote:
    """Where git is pointed. Production only ever builds one with `github`."""

    url: str
    protocol: str = "https"


def github(repo: RepoRef) -> Remote:
    return Remote(repo.url)


@dataclass(frozen=True, slots=True)
class CloneLimits:
    lookup_timeout: float
    clone_timeout: float
    max_bytes: int
    memory_bytes: int


class GitRemote:
    """`check` is called several times a second and stops git by raising."""

    def __init__(self, workdir: Path, limits: CloneLimits, check: Callable[[], None]) -> None:
        self._limits = limits
        self._check = check
        self._workdir = workdir
        self._home = workdir / "home"
        self._home.mkdir()
        self._git = shutil.which("git") or "/usr/bin/git"

    def head(self, remote: Remote) -> str:
        """The commit the default branch points to."""
        text = self._answer(remote, ["ls-remote", "--", remote.url, "HEAD"])
        if not (found := _HEAD.match(text)):
            raise AnalysisError("empty_repo", "This repository has no commits on its default branch.")
        return found[1]

    def cloned_head(self, remote: Remote, git_dir: Path) -> str:
        return self._answer(remote, ["--git-dir", str(git_dir), "rev-parse", "--verify", "HEAD"]).strip()

    def _answer(self, remote: Remote, arguments: list[str]) -> str:
        output = bytearray()

        def collect(data: bytes) -> None:
            output.extend(data)
            if len(output) > _OUTPUT_LIMIT:
                raise AnalysisError("internal", "GitHub sent an unexpected answer.")

        try:
            code, errors = self._run(
                remote, arguments, self._limits.lookup_timeout, self._check, stdout=collect
            )
        except ProcessTimeout:
            raise network_error() from None  # the size of the repository plays no part here
        if code != 0:
            raise _explain(errors)
        return output.decode("ascii", "replace")

    def clone(self, remote: Remote, target: Path, on_progress: Callable[[float, str], None]) -> int:
        """Bare-clone the default branch and return the size on disk in bytes."""
        next_size_check = 0.0

        def watch() -> None:
            nonlocal next_size_check
            self._check()
            if time.monotonic() >= next_size_check:
                self._refuse_if_too_large(target)
                next_size_check = time.monotonic() + _SIZE_CHECK_SECONDS

        def report(data: bytes) -> None:
            if found := _PERCENT.findall(data):
                phase, percent = found[-1]
                share = min(int(percent), 100) / 100
                receiving = phase == b"Receiving objects"
                on_progress(share * 0.8 if receiving else 0.8 + share * 0.2, f"{phase.decode()}: {share:.0%}")

        arguments = ["clone", "--bare", "--no-tags", "--single-branch", "--no-local", "--template=",
                     "--progress", "--", remote.url, str(target)]  # fmt: skip
        try:
            code, errors = self._run(remote, arguments, self._limits.clone_timeout, watch, stderr=report)
        except ProcessTimeout:
            raise AnalysisError("timeout", "Downloading the repository took too long.") from None
        if code != 0:
            raise self._too_large() if _TOO_LARGE.search(errors) else _explain(errors)
        self._refuse_if_too_large(target)
        return _size(target)

    def _refuse_if_too_large(self, target: Path) -> None:
        if _size(target) >= self._limits.max_bytes:
            raise self._too_large()

    def _too_large(self) -> AnalysisError:
        limit = self._limits.max_bytes // _MIB
        return AnalysisError("repo_too_large", f"The repository is larger than the limit of {limit} MB.")

    def _run(
        self,
        remote: Remote,
        arguments: list[str],
        timeout: float,
        check: Callable[[], None],
        *,
        stdout: Callable[[bytes], None] | None = None,
        stderr: Callable[[bytes], None] | None = None,
    ) -> tuple[int, str]:
        kept = bytearray()

        def keep(data: bytes) -> None:
            if stderr:
                stderr(data)
            kept.extend(data)
            del kept[:-_STDERR_KEPT]

        policy = Policy(
            memory_bytes=self._limits.memory_bytes,
            cpu_seconds=int(timeout) * 2 + 5,
            file_bytes=self._limits.max_bytes,
            read=() if remote.protocol == "https" else (remote.url.removeprefix("file://"),),
            write=(str(self._workdir),),
            connect_ports=_HTTPS_PORTS,
        )
        config = [part for entry in _CONFIG for part in ("-c", entry)]
        launcher = [sys.executable, "-I", "-m", "codecity.worker.sandbox", policy.dump()]
        code = supervise(
            [*launcher, self._git, *config, *arguments],
            env=self._environment(remote),
            cwd=self._workdir,
            timeout=timeout,
            check=check,
            stdout=stdout,
            stderr=keep,
        )
        return code, kept.decode("utf-8", "replace")

    def _environment(self, remote: Remote) -> dict[str, str]:
        """Everything git gets to see. Nothing is inherited from the worker."""
        return {
            "PATH": os.pathsep.join(dict.fromkeys((str(Path(self._git).parent), "/usr/bin", "/bin"))),
            "HOME": str(self._home),
            "XDG_CONFIG_HOME": str(self._home),
            "TMPDIR": str(self._home),
            "LC_ALL": "C",
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_ALLOW_PROTOCOL": remote.protocol,  # also beats any protocol.* configuration
            "GIT_PROTOCOL_FROM_USER": "0",
            "GIT_TERMINAL_PROMPT": "0",
            "GIT_ASKPASS": "",
            "SSH_ASKPASS": "",
            "GIT_LFS_SKIP_SMUDGE": "1",
        }


def _explain(errors: str) -> AnalysisError:
    if _MOVED.search(errors):
        return AnalysisError("not_found", "This repository has moved. Submit its current address.")
    if _GONE.search(errors):
        return AnalysisError("not_found", "There is no public repository at this address.")
    return network_error()


def _size(root: Path) -> int:
    total, pending = 0, [str(root)]
    while pending:
        try:
            with os.scandir(pending.pop()) as entries:
                for entry in entries:
                    if entry.is_dir(follow_symlinks=False):
                        pending.append(entry.path)
                    else:
                        total += entry.stat(follow_symlinks=False).st_size
        except FileNotFoundError:
            continue  # git renames and removes files while we look
    return total

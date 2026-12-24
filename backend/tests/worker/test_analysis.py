"""The real engine behind the real sandbox, on repositories made to break it."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

from codecity.engine.format import read
from codecity.engine.model import AnalysisError, ChunkEvent, ProgressEvent
from codecity.server.repo import RepoRef
from codecity.worker.analysis import AnalysisLimits, analyse
from codecity.worker.protocol import Finished
from worker.conftest import GIT_ENV, git


def run(repo: Path, tmp_path: Path, *, memory_mib: int = 2048) -> tuple[Finished, list]:
    events: list[ProgressEvent | ChunkEvent] = []
    work = tmp_path / "work"
    work.mkdir()
    result = analyse(
        repo,
        RepoRef("o", "r"),
        git(repo, "rev-parse", "HEAD"),
        workdir=work,
        limits=AnalysisLimits(60, memory_mib << 20, 1, 1000, 1000),
        check=lambda: None,
        on_event=events.append,
    )
    return result, events


def add_object(repo: Path, kind: str, data: bytes) -> str:
    command = ["git", "hash-object", "-w", "-t", kind, "--stdin"]
    done = subprocess.run(command, cwd=repo, env=GIT_ENV, input=data, capture_output=True, check=True)
    return done.stdout.decode().strip()


def test_the_shipped_engine_works_inside_the_sandbox(upstream: Path, tmp_path: Path) -> None:
    git(tmp_path, "clone", "-q", "--bare", str(upstream), "clone.git")
    result, events = run(tmp_path / "clone.git", tmp_path)
    city = read(result.artifact)
    assert (result.files, result.commits) == (2, 2)
    assert "PRED" in city
    assert [event.kind for event in events if isinstance(event, ChunkEvent)] == ["skeleton", "district"]


@pytest.mark.skipif(sys.platform != "linux", reason="macOS does not enforce RLIMIT_AS")
def test_a_tree_that_unfolds_into_billions_of_files(tmp_path: Path) -> None:
    """Ten trees, each holding the next one ten times. The clone has a few KB; git runs out of memory."""
    repo = tmp_path / "bomb.git"
    git(tmp_path, "init", "-q", "--bare", "-b", "main", str(repo))
    mode, name, entry = b"100644", b"f%d.py", add_object(repo, "blob", b"x = 1\n")
    for _ in range(10):
        entries = [mode + b" " + name % i + b"\0" + bytes.fromhex(entry) for i in range(10)]
        mode, name, entry = b"40000", b"d%d", add_object(repo, "tree", b"".join(entries))
    git(repo, "update-ref", "refs/heads/main", git(repo, "commit-tree", "-m", "Boom", entry))
    with pytest.raises(AnalysisError) as caught:
        run(repo, tmp_path, memory_mib=400)
    assert caught.value.code == "repo_too_large"

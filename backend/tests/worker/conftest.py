from __future__ import annotations

import os
import shutil
import subprocess
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from psycopg_pool import ConnectionPool
from server.postgres import database, database_factory, migrated_database, sql

from codecity.worker.queue import JobQueue, RetryPolicy

__all__ = ["database", "database_factory", "migrated_database", "sql"]

GIT_ENV = {
    "PATH": os.environ["PATH"],
    "GIT_CONFIG_NOSYSTEM": "1",
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_AUTHOR_NAME": "Ada",
    "GIT_AUTHOR_EMAIL": "ada",
    "GIT_COMMITTER_NAME": "Ada",
    "GIT_COMMITTER_EMAIL": "ada",
}


def git(cwd: Path, *arguments: str) -> str:
    done = subprocess.run(
        ["git", *arguments], cwd=cwd, env=GIT_ENV, check=True, capture_output=True, text=True
    )
    return done.stdout.strip()


@pytest.fixture
def pool(database: str) -> Iterator[ConnectionPool]:
    with ConnectionPool(database, min_size=1, max_size=40, timeout=10) as pool:
        yield pool


@pytest.fixture
def make_queue(pool: ConnectionPool) -> Callable[..., JobQueue]:
    def make(worker: str = "a", lease: float = 30, max_failures: int = 3, backoff: float = 0) -> JobQueue:
        return JobQueue(pool, worker=worker, lease_seconds=lease, retry=RetryPolicy(max_failures, backoff))

    return make


@pytest.fixture(scope="session")
def upstream_template(tmp_path_factory: pytest.TempPathFactory) -> Path:
    root = tmp_path_factory.mktemp("template") / "upstream"
    root.mkdir()
    git(root, "init", "-q", "-b", "trunk")
    (root / "a.py").write_text("print('a')\n")
    git(root, "add", ".")
    git(root, "commit", "-qm", "first")
    git(root, "tag", "v1")
    git(root, "branch", "other")
    (root / "b.py").write_text("print('b')\n")
    git(root, "add", ".")
    git(root, "commit", "-qm", "fix: second")
    return root


@pytest.fixture
def upstream(upstream_template: Path, tmp_path: Path) -> Path:
    """A small repository to clone from, with a tag and a second branch that must not come along."""
    return Path(shutil.copytree(upstream_template, tmp_path / "upstream"))

"""Helpers for the ML tests. In its own module so that tests can import the types."""

from __future__ import annotations

import os
import subprocess
from collections.abc import Callable
from pathlib import Path

from codecity.ml.dataset import Example

ExampleFactory = Callable[..., Example]


class RepoBuilder:
    """A small git repository in which every commit has a chosen committer date."""

    def __init__(self, root: Path) -> None:
        self.root = root
        root.mkdir(parents=True)
        self.git("init", "--quiet", "--initial-branch=main")

    def git(self, *arguments: str, time: int = 1_500_000_000, author: str = "Ada") -> str:
        environment = {
            "PATH": os.environ["PATH"],
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_AUTHOR_NAME": author,
            "GIT_AUTHOR_EMAIL": f"{author.lower()}@example.invalid",
            "GIT_COMMITTER_NAME": author,
            "GIT_COMMITTER_EMAIL": f"{author.lower()}@example.invalid",
            "GIT_AUTHOR_DATE": f"{time} +0000",
            "GIT_COMMITTER_DATE": f"{time} +0000",
        }
        done = subprocess.run(
            ["git", *arguments], cwd=self.root, env=environment, check=True, capture_output=True, text=True
        )
        return done.stdout.strip()

    def write(self, path: str, text: str) -> None:
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")

    def commit(self, message: str, time: int, author: str = "Ada") -> str:
        self.git("add", "--all")
        self.git("commit", "--quiet", "--allow-empty", "-m", message, time=time, author=author)
        return self.git("rev-parse", "HEAD")

    @property
    def git_dir(self) -> Path:
        return self.root / ".git"

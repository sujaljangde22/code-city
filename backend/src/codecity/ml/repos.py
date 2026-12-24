"""Which repositories the experiment uses, and how they are fetched.

The pool was written by hand before any score existed; everything after that is mechanical.
"""

from __future__ import annotations

import hashlib
import os
import shutil
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from codecity.ml.protocol import MAX_CLONE_BYTES

Split = Literal["train", "test"]
LANGUAGES = ("Python", "JavaScript", "TypeScript")

POOL: dict[str, tuple[str, ...]] = {
    "Python": (
        "pytest-dev/pytest",
        "scrapy/scrapy",
        "pydantic/pydantic",
        "aio-libs/aiohttp",
        "celery/celery",
        "mitmproxy/mitmproxy",
        "python-poetry/poetry",
        "pypa/pip",
        "sqlalchemy/sqlalchemy",
        "networkx/networkx",
        "dask/dask",
        "mesonbuild/meson",
        "conan-io/conan",
        "sphinx-doc/sphinx",
        "pylint-dev/pylint",
        "python/mypy",
        "certbot/certbot",
        "qutebrowser/qutebrowser",
        "locustio/locust",
        "borgbackup/borg",
        "scikit-learn/scikit-learn",
        "yt-dlp/yt-dlp",
    ),
    "JavaScript": (
        "webpack/webpack",
        "eslint/eslint",
        "axios/axios",
        "chartjs/Chart.js",
        "nodejs/undici",
        "fastify/fastify",
        "Automattic/mongoose",
        "sveltejs/svelte",
        "openlayers/openlayers",
        "louislam/uptime-kuma",
        "videojs/video.js",
        "TryGhost/Ghost",
        "jitsi/jitsi-meet",
        "npm/cli",
        "meteor/meteor",
        "parcel-bundler/parcel",
    ),
    "TypeScript": (
        "vitejs/vite",
        "typeorm/typeorm",
        "prisma/prisma",
        "trpc/trpc",
        "TanStack/query",
        "excalidraw/excalidraw",
        "nestjs/nest",
        "reduxjs/redux-toolkit",
        "honojs/hono",
        "drizzle-team/drizzle-orm",
        "nuxt/nuxt",
        "remix-run/react-router",
        "jestjs/jest",
        "typescript-eslint/typescript-eslint",
        "outline/outline",
        "payloadcms/payload",
        "apollographql/apollo-client",
    ),
}

QUOTAS: dict[str, dict[Split, int]] = {
    "Python": {"test": 4, "train": 8},
    "JavaScript": {"test": 3, "train": 5},
    "TypeScript": {"test": 3, "train": 7},
}

# Shown in the app, therefore never trained on.
PRELOADED = (
    "pallets/flask",
    "psf/requests",
    "expressjs/express",
    "vuejs/core",
    "django/django",
    "sujaljangde22/one-more-loop",
)


@dataclass(frozen=True, slots=True)
class Clone:
    name: str
    path: Path
    head: str
    bytes: int


class CloneRejected(Exception):
    """The repository cannot be used; the message is the reason recorded in the manifest."""


class CloneTooLarge(CloneRejected):
    pass


def draw_order(language: str) -> list[str]:
    """The pool in an order nobody chose."""
    return sorted(POOL[language], key=lambda name: hashlib.sha256(f"codecity-ml-v1:{name}".encode()).digest())


def clone_dir(clones: Path, name: str) -> Path:
    return clones / (name.replace("/", "__") + ".git")


def ensure_clone(name: str, clones: Path) -> Clone:
    """Clone unless another process already has. Stops as soon as the size limit is passed."""
    target = clone_dir(clones, name)
    refused = target.with_suffix(".too-large")  # so that a rerun does not download it all again
    if refused.exists():
        raise CloneRejected(refused.read_text(encoding="utf-8"))
    if not target.exists():
        clones.mkdir(parents=True, exist_ok=True)
        partial = target.with_name(f"{target.name}.tmp-{os.getpid()}-{time.monotonic_ns()}")
        try:
            _clone(name, partial)
            if not target.exists():
                partial.rename(target)
        except CloneTooLarge as rejection:
            refused.write_text(str(rejection), encoding="utf-8")
            raise
        finally:
            shutil.rmtree(partial, ignore_errors=True)
    size = tree_bytes(target)
    if size > MAX_CLONE_BYTES:
        raise CloneRejected(f"clone is {size >> 20} MB")
    head = subprocess.run(
        ["git", "-C", str(target), "rev-parse", "HEAD"], check=True, capture_output=True, text=True
    ).stdout.strip()
    return Clone(name, target, head, size)


def _clone(name: str, target: Path) -> None:
    process = subprocess.Popen(
        ["git", "clone", "--quiet", "--bare", "--no-tags", f"https://github.com/{name}.git", str(target)],
        env={**os.environ, "GIT_TERMINAL_PROMPT": "0"},
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        while process.poll() is None:
            time.sleep(0.5)
            if tree_bytes(target) > MAX_CLONE_BYTES:
                raise CloneTooLarge(f"clone passed {MAX_CLONE_BYTES >> 20} MB")
    finally:
        if process.poll() is None:
            process.terminate()
            process.wait()
    if process.returncode:
        raise CloneRejected("git clone failed")


def tree_bytes(root: Path) -> int:
    total = 0
    for directory, _, names in os.walk(root):
        for name in names:
            try:
                total += os.lstat(os.path.join(directory, name)).st_size
            except FileNotFoundError:  # git renames its temporary packs while we look
                continue
    return total

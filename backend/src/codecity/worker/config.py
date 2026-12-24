"""Worker settings. The defaults fit the limits in docker-compose.yml."""

from __future__ import annotations

import tempfile
from pathlib import Path

from pydantic import Field

from codecity.server.config import DatabaseSettings

MIB = 1024 * 1024


class WorkerSettings(DatabaseSettings):
    scratch_dir: Path = Path(tempfile.gettempdir())
    pulse_file: Path | None = None  # touched while the worker is alive; read by the health check

    lease_seconds: float = Field(default=15, ge=1)
    poll_seconds: float = Field(default=2, gt=0)
    max_failures: int = Field(default=3, ge=1)
    backoff_seconds: float = Field(default=5, ge=0)

    lookup_timeout: float = Field(default=20, gt=0)
    clone_timeout: float = Field(default=300, gt=0)
    max_clone_mib: int = Field(default=512, ge=1)
    analysis_timeout: float = Field(default=600, gt=0)
    analysis_memory_mib: int = Field(default=2048, ge=256)
    parse_workers: int = Field(default=2, ge=1, le=32)
    max_commits: int = Field(default=150_000, ge=1)
    max_files: int = Field(default=20_000, ge=1)

    keep_chunks_hours: float = Field(default=1, gt=0)
    keep_jobs_days: float = Field(default=7, gt=0)
    keep_old_cities_days: float = Field(default=30, gt=0)
    max_chunks_mib: int = Field(default=1024, ge=0)  # of finished jobs
    max_cities_mib: int = Field(default=4096, ge=0)

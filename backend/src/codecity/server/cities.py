"""The CitySummary of docs/API.md, built in one place for the API and for the `done` event."""

from __future__ import annotations

from typing import Any, LiteralString, TypedDict
from urllib.parse import quote

SUMMARY_COLUMNS: LiteralString = (
    "c.owner, c.name, c.sha, c.engine, c.raw_bytes, c.files, c.commits, c.first_commit, c.last_commit,"
    " extract(epoch FROM c.analysed_at)::bigint"
)


class CitySummary(TypedDict):
    owner: str
    name: str
    sha: str
    engine: str  # version that made the city
    url: str
    bytes: int
    files: int
    commits: int
    firstCommit: int
    lastCommit: int
    analysedAt: int


def summary(row: tuple[Any, ...]) -> CitySummary:
    """From a row of SUMMARY_COLUMNS. The engine version is part of the URL because responses
    are cached for a year, and a newer engine produces another file for the same commit."""
    owner, name, sha, engine, raw_bytes, files, commits, first_commit, last_commit, analysed_at = row
    return CitySummary(
        owner=owner,
        name=name,
        sha=sha,
        engine=engine,
        url=f"/api/cities/{owner}/{name}/{sha}.bin?engine={quote(engine, safe='')}",
        bytes=raw_bytes,
        files=files,
        commits=commits,
        firstCommit=first_commit,
        lastCommit=last_commit,
        analysedAt=analysed_at,
    )

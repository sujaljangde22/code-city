"""Features of every candidate file at the revision a history was read from.

The input is a History and its FileFacts and nothing else. There is no date argument: "now" is the
landing time of the last commit in the history, so there is no way to ask for anything later,
and training and serving run the same code.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np
import numpy.typing as npt

from codecity.engine.model import FileFacts, History
from codecity.ml.labels import edited_files, fixed_files, is_edit, is_focused_fix
from codecity.ml.protocol import DAY, HORIZON
from codecity.ml.timeline import landed_by, landing_times

Matrix = npt.NDArray[np.float64]

FIX_HALF_LIFE_DAYS = 180.0
PER_FILE = (
    "lines",
    "complexity",
    "functions",
    "commits",
    "commits_30d",
    "commits_90d",
    "commits_365d",
    "churn",
    "churn_365d",
    "fixes",
    "fixes_365d",
    "fixes_recency",
    "authors",
    "age_days",
    "idle_days",
    "fan_in",
    "fan_out",
    "coupled",
)
REPO_LEVEL = ("repo_fix_share_logit",)
FEATURES = PER_FILE + REPO_LEVEL
_COLUMN = {name: index for index, name in enumerate(PER_FILE)}


@dataclass(frozen=True, slots=True)
class FeatureTable:
    """One row per candidate, ordered by path. `raw` holds plain values, `x` what a model sees."""

    file_ids: tuple[int, ...]
    paths: tuple[str, ...]
    raw: Matrix  # (files, PER_FILE)
    x: Matrix  # (files, FEATURES)

    def column(self, name: str) -> npt.NDArray[np.float64]:
        values: npt.NDArray[np.float64] = self.raw[:, _COLUMN[name]]
        return values


def candidates(facts: Sequence[FileFacts]) -> list[FileFacts]:
    return sorted((f for f in facts if f.lang.parsed and not f.is_test), key=lambda f: f.path)


def feature_table(history: History, facts: Sequence[FileFacts]) -> FeatureTable:
    files = candidates(facts)
    raw = _raw(history, files)
    share = _recent_fix_share(history, files)
    logit = np.full((len(files), 1), np.log((share + 0.01) / (1.01 - share)))
    return FeatureTable(
        file_ids=tuple(f.file_id for f in files),
        paths=tuple(f.path for f in files),
        raw=raw,
        x=np.hstack([percentile_ranks(raw), logit]),
    )


def _raw(history: History, files: Sequence[FileFacts]) -> Matrix:
    raw = np.zeros((len(files), len(PER_FILE)))
    if not files:
        return raw
    row_of = {f.file_id: row for row, f in enumerate(files)}
    for name, values in (
        ("lines", [f.loc for f in files]),
        ("complexity", [f.complexity for f in files]),
        ("functions", [f.functions for f in files]),
        ("fan_in", [f.fan_in for f in files]),
        ("fan_out", [f.fan_out for f in files]),
        ("coupled", [f.coupled for f in files]),
    ):
        raw[:, _COLUMN[name]] = values

    landing = landing_times(history.mainline)
    now = int(landing[-1])
    first = np.array([landing[history.files[f.file_id].paths[0][0]] for f in files], dtype=np.int64)
    last = first.copy()
    authors: list[set[int]] = [set() for _ in files]

    def add(name: str, row: int, amount: float) -> None:
        raw[row, _COLUMN[name]] += amount

    for commit in history.commits:
        landed = int(landing[commit.mainline_index])
        days = (now - landed) / DAY
        focused_fix = is_focused_fix(commit)
        for file_id in edited_files(commit):
            row = row_of.get(file_id)
            if row is None:
                continue
            authors[row].add(commit.author)
            last[row] = max(last[row], landed)
            add("commits", row, 1)
            for window in (30, 90, 365):
                if days < window:
                    add(f"commits_{window}d", row, 1)
            if focused_fix:
                add("fixes", row, 1)
                add("fixes_recency", row, 0.5 ** (days / FIX_HALF_LIFE_DAYS))
                if days < 365:
                    add("fixes_365d", row, 1)
        for change in commit.changes:
            row = row_of.get(change.file_id)
            if row is not None and is_edit(change):
                add("churn", row, change.added + change.deleted)
                if days < 365:
                    add("churn_365d", row, change.added + change.deleted)

    raw[:, _COLUMN["authors"]] = [len(names) for names in authors]
    raw[:, _COLUMN["age_days"]] = (now - first) / DAY
    raw[:, _COLUMN["idle_days"]] = (now - last) / DAY
    return raw


def _recent_fix_share(history: History, files: Sequence[FileFacts]) -> float:
    """Share of candidates fixed in the horizon that has just ended: last period's base rate."""
    if not files:
        return 0.0
    landing = landing_times(history.mainline)
    start = landed_by(landing, int(landing[-1]) - HORIZON)
    fixed = fixed_files(history, start, len(landing))
    return sum(f.file_id in fixed for f in files) / len(files)


def percentile_ranks(values: npt.NDArray[Any]) -> Matrix:
    """Column-wise ranks scaled to 0..1; equal values share their mean rank."""
    rows, columns = values.shape
    ranks = np.full((rows, columns), 0.5)
    if rows < 2:
        return ranks
    for column in range(columns):
        _, group, sizes = np.unique(values[:, column], return_inverse=True, return_counts=True)
        below = np.cumsum(sizes) - sizes
        ranks[:, column] = (below + (sizes - 1) / 2)[group] / (rows - 1)
    return ranks

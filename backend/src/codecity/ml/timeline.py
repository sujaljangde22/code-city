"""One clock for features and labels: the moment a commit reached the main branch."""

from __future__ import annotations

from collections.abc import Sequence

import numpy as np
import numpy.typing as npt

from codecity.engine.model import Commit

Times = npt.NDArray[np.int64]


def landing_times(mainline: Sequence[Commit]) -> Times:
    """Per mainline commit, the largest committer time up to and including it.

    A commit cannot have landed before its ancestor. With the running maximum, a commit whose
    date was rewritten into the past never becomes visible before its parents do.
    """
    return np.maximum.accumulate(np.array([commit.time for commit in mainline], dtype=np.int64))


def landed_by(landing: Times, moment: int) -> int:
    """How many mainline commits had landed by `moment` (inclusive)."""
    return int(np.searchsorted(landing, moment, side="right"))


def lagging_share(mainline: Sequence[Commit], tolerance: int) -> float:
    """Share of commits whose own date is more than `tolerance` seconds before their landing time."""
    own = np.array([commit.time for commit in mainline], dtype=np.int64)
    return float(np.mean(landing_times(mainline) - own > tolerance))

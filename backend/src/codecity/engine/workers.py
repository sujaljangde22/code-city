"""How many processes to use."""

from __future__ import annotations

import os

_MOST = 3


def worker_count(requested: int) -> int:
    """`requested`, or one less than the usable cores, up to a small cap, when it is 0."""
    if requested > 0:
        return requested
    try:
        cores = len(os.sched_getaffinity(0))  # type: ignore[attr-defined,unused-ignore]
    except AttributeError:
        cores = os.cpu_count() or 1
    return max(1, min(_MOST, cores - 1))

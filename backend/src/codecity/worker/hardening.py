"""Protects the worker from its own children, which run as the same user."""

from __future__ import annotations

import ctypes
import sys

_PR_SET_DUMPABLE = 4


def hide_from_children() -> None:
    """A non-dumpable process cannot be traced, and /proc/<pid>/{environ,mem} is closed to other
    processes of its user. A child that execs becomes dumpable again, which does no harm."""
    if sys.platform == "linux":
        ctypes.CDLL(None).prctl(_PR_SET_DUMPABLE, 0, 0, 0, 0)

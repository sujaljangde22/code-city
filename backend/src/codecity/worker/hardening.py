"""Protects the worker from its own children, which run as the same user."""

from __future__ import annotations

import ctypes
import sys

_PR_SET_DUMPABLE = 4
_PR_SET_CHILD_SUBREAPER = 36
_adopts = False


def hide_from_children() -> None:
    """A non-dumpable process cannot be traced, and /proc/<pid>/{environ,mem} is closed to other
    processes of its user. A child that execs becomes dumpable again, which does no harm."""
    if sys.platform == "linux":
        ctypes.CDLL(None).prctl(_PR_SET_DUMPABLE, 0, 0, 0, 0)


def adopt_orphans() -> None:
    """A process whose parent dies becomes a child of the worker instead of the container's init,
    so `supervise` also finds what left its process group. Only Linux has this."""
    global _adopts
    if sys.platform == "linux":
        _adopts = ctypes.CDLL(None).prctl(_PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) == 0


def adopts_orphans() -> bool:
    return _adopts

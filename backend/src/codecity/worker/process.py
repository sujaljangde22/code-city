"""Runs a program that may hang, flood us or refuse to die."""

from __future__ import annotations

import contextlib
import os
import selectors
import signal
import subprocess
import time
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path

from codecity.worker import hardening

TICK = 0.2
_DRAIN_SECONDS = 5.0
_ORPHAN_SECONDS = 5.0

Sink = Callable[[bytes], None]


class ProcessTimeout(Exception):
    pass


def supervise(
    argv: Sequence[str],
    *,
    env: Mapping[str, str],
    cwd: Path,
    timeout: float,
    check: Callable[[], None],
    stdout: Sink | None = None,
    stderr: Sink | None = None,
) -> int:
    """Run to the end and return the exit code (negative for a signal).

    `check` is called several times a second and stops the program by raising; so do the sinks.
    However this returns, every process in the program's group has been killed by then, and in a
    worker that called `adopt_orphans`, so has every other process it left behind.
    """
    deadline = time.monotonic() + timeout
    process = subprocess.Popen(
        argv,
        env=dict(env),
        cwd=cwd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE if stdout else subprocess.DEVNULL,
        stderr=subprocess.PIPE if stderr else subprocess.DEVNULL,
        start_new_session=True,
        umask=0o077,
    )
    try:
        with selectors.DefaultSelector() as selector:
            for pipe, sink in ((process.stdout, stdout), (process.stderr, stderr)):
                if pipe and sink:
                    selector.register(pipe, selectors.EVENT_READ, sink)
            while process.poll() is None:
                check()
                if time.monotonic() > deadline:
                    raise ProcessTimeout
                if selector.get_map():
                    _pump(selector, TICK)
                else:
                    with contextlib.suppress(subprocess.TimeoutExpired):
                        process.wait(TICK)
            _kill_group(process.pid)  # stragglers would keep the pipes open
            drained = time.monotonic() + _DRAIN_SECONDS
            while selector.get_map() and time.monotonic() < drained:
                _pump(selector, TICK)
        return process.returncode
    finally:
        _kill_group(process.pid)
        process.wait()
        _kill_orphans()
        for pipe in (process.stdout, process.stderr):
            if pipe:
                pipe.close()


def _pump(selector: selectors.BaseSelector, timeout: float) -> None:
    for key, _ in selector.select(timeout):
        if data := os.read(key.fd, 1 << 20):
            key.data(data)
        else:
            selector.unregister(key.fileobj)


def _kill_group(leader: int) -> None:
    # macOS answers EPERM instead of ESRCH once only a zombie is left.
    with contextlib.suppress(ProcessLookupError, PermissionError):
        os.killpg(leader, signal.SIGKILL)


def _kill_orphans() -> None:
    """Each one killed may hand us children of its own, so look until there are none."""
    deadline = time.monotonic() + _ORPHAN_SECONDS
    while hardening.adopts_orphans() and time.monotonic() < deadline:
        lists = Path("/proc/self/task").glob("*/children")
        orphans = [int(pid) for children in lists for pid in children.read_text().split()]
        if not orphans:
            return
        for pid in orphans:
            os.kill(pid, signal.SIGKILL)
        for pid in orphans:
            os.waitpid(pid, 0)

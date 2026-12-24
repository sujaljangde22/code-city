from __future__ import annotations

import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

from codecity.worker.process import ProcessTimeout, supervise

ENV = {"PATH": os.environ["PATH"]}
# Starts a grandchild that ignores SIGTERM, tells both pids, and hangs.
TREE = """
import os, subprocess, sys, time
code = "import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(600)"
child = subprocess.Popen([sys.executable, "-c", code])
print(os.getpid(), child.pid, flush=True)
{then}
"""


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def assert_dead(pids: list[int]) -> None:
    deadline = time.monotonic() + 5
    while any(alive(pid) for pid in pids):  # a killed grandchild waits a moment for init to reap it
        assert time.monotonic() < deadline, "a process survived"
        time.sleep(0.02)


def run(code: str, tmp_path: Path, timeout: float = 20, check=lambda: None, **sinks) -> int:
    return supervise(
        [sys.executable, "-c", code], env=ENV, cwd=tmp_path, timeout=timeout, check=check, **sinks
    )


def test_timeout_kills_the_whole_tree(tmp_path: Path) -> None:
    output = bytearray()
    with pytest.raises(ProcessTimeout):
        run(TREE.format(then="time.sleep(600)"), tmp_path, timeout=1, stdout=output.extend)
    pids = [int(pid) for pid in output.split()]
    assert len(pids) == 2
    assert_dead(pids)


def test_children_left_behind_are_killed(tmp_path: Path) -> None:
    output = bytearray()
    assert run(TREE.format(then=""), tmp_path, stdout=output.extend) == 0
    assert_dead([int(pid) for pid in output.split()])


# The program starts a process in a new session, which starts another one in yet another.
ESCAPE = """
import sys
from pathlib import Path
from codecity.worker.hardening import adopt_orphans, hide_from_children
from codecity.worker.process import supervise

RUN = "import subprocess, sys, time; subprocess.Popen([sys.executable, '-c', {!r}], start_new_session=True);"
last = "import os, time; print(os.getpid(), flush=True); time.sleep(600)"
program = RUN.format(RUN.format(last) + " time.sleep(600)") + " time.sleep(1)"

hide_from_children()
adopt_orphans()
output = bytearray()
command = [sys.executable, "-c", program]
supervise(command, env={}, cwd=Path("."), timeout=20, check=lambda: None, stdout=output.extend)
print(output.decode(), flush=True)
sys.stdin.read()
"""


@pytest.mark.skipif(sys.platform != "linux", reason="needs PR_SET_CHILD_SUBREAPER")
def test_a_process_cannot_escape_by_starting_its_own_session(tmp_path: Path) -> None:
    """It would run on beside the next job, and nothing would ever stop it."""
    with subprocess.Popen(
        [sys.executable, "-c", ESCAPE], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True
    ) as worker:
        assert worker.stdout
        pid = int(worker.stdout.readline())
        assert not alive(pid)
        worker.communicate("")


def test_check_stops_the_program(tmp_path: Path) -> None:
    output = bytearray()

    def check() -> None:
        if output:
            raise InterruptedError

    with pytest.raises(InterruptedError):
        run(TREE.format(then="time.sleep(600)"), tmp_path, check=check, stdout=output.extend)
    assert_dead([int(pid) for pid in output.split()])


def test_a_sink_that_raises_stops_the_program(tmp_path: Path) -> None:
    def refuse(_: bytes) -> None:
        raise ValueError

    with pytest.raises(ValueError):
        run("while True: print('x' * 1000)", tmp_path, stdout=refuse)


def test_all_output_arrives(tmp_path: Path) -> None:
    out, err = bytearray(), bytearray()
    code = "import sys; sys.stdout.write('o' * 3_000_000); sys.stderr.write('e' * 3_000_000); sys.exit(3)"
    assert run(code, tmp_path, stdout=out.extend, stderr=err.extend) == 3
    assert (len(out), len(err)) == (3_000_000, 3_000_000)
    assert run("import os; os.kill(os.getpid(), 11)", tmp_path) == -11

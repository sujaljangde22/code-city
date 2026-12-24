from __future__ import annotations

import os
import socket
import subprocess
import sys
from pathlib import Path

import pytest

from codecity.worker import landlock
from codecity.worker.sandbox import Policy

needs_landlock = pytest.mark.skipif(landlock.abi() < 6, reason="needs Linux with Landlock ABI 6")


def sandboxed(tmp_path: Path, code: str, **overrides) -> subprocess.CompletedProcess[str]:
    """Runs `code` behind the launcher that git runs behind."""
    scratch = tmp_path / "scratch"
    scratch.mkdir(exist_ok=True)
    limits = {"memory_bytes": 1 << 31, "cpu_seconds": 20, "file_bytes": 1_000_000}
    policy = Policy(**limits | {"read": (), "write": (str(scratch),)} | overrides)
    launcher = [sys.executable, "-I", "-m", "codecity.worker.sandbox", policy.dump()]
    command = [*launcher, sys.executable, "-c", code]
    return subprocess.run(command, cwd=scratch, capture_output=True, text=True, timeout=30, check=False)


def test_policy_survives_the_command_line() -> None:
    policy = Policy(1, 2, 3, ("a b", 'c"'), ("d",), (443,))
    assert Policy.parse(policy.dump()) == policy


def test_file_size_and_cpu_time_are_limited(tmp_path: Path) -> None:
    write = "open('f', 'wb').write(b'x' * 3_000_000)"
    assert "File too large" in sandboxed(tmp_path, write).stderr
    assert sandboxed(tmp_path, "while True: pass", cpu_seconds=1).returncode == -24  # SIGXCPU


@pytest.mark.skipif(sys.platform != "linux", reason="macOS does not enforce RLIMIT_AS")
def test_memory_is_limited(tmp_path: Path) -> None:
    done = sandboxed(tmp_path, "x = bytearray(600_000_000)", memory_bytes=500_000_000)
    assert "MemoryError" in done.stderr


@needs_landlock
def test_only_the_listed_places_can_be_read_or_written(tmp_path: Path) -> None:
    (tmp_path / "secret").write_text("s")
    (tmp_path / "repo").mkdir()
    (tmp_path / "repo" / "file").write_text("ok")
    read = f"print(open({str(tmp_path / 'secret')!r}).read())"
    assert "PermissionError" in sandboxed(tmp_path, read).stderr
    allowed = {"read": (str(tmp_path / "repo"),)}
    read = f"print(open({str(tmp_path / 'repo/file')!r}).read())"
    assert sandboxed(tmp_path, read, **allowed).stdout == "ok\n"
    write = f"open({str(tmp_path / 'repo/file')!r}, 'w')"
    assert "PermissionError" in sandboxed(tmp_path, write, **allowed).stderr
    assert sandboxed(tmp_path, "open('mine', 'w').write('x')").returncode == 0


@needs_landlock
def test_only_the_listed_ports_can_be_reached(tmp_path: Path) -> None:
    with socket.create_server(("127.0.0.1", 0)) as server:
        port = server.getsockname()[1]
        connect = f"import socket; socket.create_connection(('127.0.0.1', {port}), 5)"
        assert "PermissionError" in sandboxed(tmp_path, connect).stderr
        assert "PermissionError" in sandboxed(tmp_path, connect, connect_ports=(443,)).stderr
        assert sandboxed(tmp_path, connect, connect_ports=(port,)).returncode == 0


@needs_landlock
@pytest.mark.parametrize(("ports", "seen"), [((443,), "nameserver"), ((), "PermissionError")])
def test_name_servers_can_be_read_through_a_link_but_only_with_a_network(tmp_path: Path, ports, seen) -> None:
    """Ubuntu keeps them under /run, which is closed otherwise. Containers have the file itself in /etc."""
    kept, link = tmp_path / "run" / "resolv.conf", tmp_path / "resolv.conf"
    kept.parent.mkdir()
    kept.write_text("nameserver")
    (kept.parent / "other").write_text("other")
    link.symlink_to(kept)
    policy = Policy(1 << 31, 20, 1_000_000, (), (), ports)
    code = f"""
from codecity.worker import sandbox
sandbox._RESOLVER = {str(link)!r}
sandbox.apply(sandbox.Policy.parse({policy.dump()!r}))
for path in {str(link)!r}, {str(kept.parent / "other")!r}:
    try:
        print(open(path).read())
    except OSError as error:
        print(type(error).__name__)
"""
    done = subprocess.run(
        [sys.executable, "-c", code], capture_output=True, text=True, timeout=30, check=False
    )
    assert done.stdout.split() == [seen, "PermissionError"]


@needs_landlock
def test_the_worker_is_out_of_reach(tmp_path: Path) -> None:
    assert "PermissionError" in sandboxed(tmp_path, f"import os; os.kill({os.getpid()}, 0)").stderr
    assert "PermissionError" in sandboxed(tmp_path, f"open('/proc/{os.getpid()}/environ').read()").stderr

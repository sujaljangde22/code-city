"""What a process that touches a hostile repository gives up before it starts.

The analysis child calls `apply` itself. For git, `python -m codecity.worker.sandbox POLICY
command...` applies the policy and then becomes the command.
"""

from __future__ import annotations

import contextlib
import json
import os
import resource
import signal
import sys
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from codecity.worker import landlock

_SYSTEM_READ = ("/usr", "/lib", "/lib64", "/bin", "/etc", "/proc", "/dev/null", "/dev/zero", "/dev/urandom")
# Outside containers this is often a link to a file under /run. The rule is for the file it leads to.
_RESOLVER = "/etc/resolv.conf"
_SYSTEM_WRITE = ("/dev/null", "/dev/shm")  # noqa: S108 - semaphores of multiprocessing live there


@dataclass(frozen=True, slots=True)
class Policy:
    """Resource limits hold per process; the container's limits hold for all of them together."""

    memory_bytes: int
    cpu_seconds: int
    file_bytes: int
    read: tuple[str, ...]
    write: tuple[str, ...]
    connect_ports: tuple[int, ...] = ()

    def dump(self) -> str:
        return json.dumps(asdict(self))

    @staticmethod
    def parse(text: str) -> Policy:
        fields: dict[str, Any] = {
            name: tuple(value) if isinstance(value, list) else value
            for name, value in json.loads(text).items()
        }
        return Policy(**fields)


def apply(policy: Policy) -> None:
    _limit(resource.RLIMIT_CORE, 0)
    _limit(resource.RLIMIT_CPU, policy.cpu_seconds, grace=5)  # SIGXCPU first, so the reason can be told
    _limit(resource.RLIMIT_FSIZE, policy.file_bytes)
    _limit(resource.RLIMIT_NOFILE, 1024)
    if sys.platform == "linux":
        _limit(resource.RLIMIT_AS, policy.memory_bytes)
        # If the container runs out of memory, the kernel should take this process and not the worker.
        with contextlib.suppress(OSError):
            Path("/proc/self/oom_score_adj").write_text("1000")
    interpreter = (sys.prefix, sys.base_prefix, str(Path(__file__).parents[2]))
    landlock.restrict(
        read=(*_SYSTEM_READ, *interpreter, *policy.read, *((_RESOLVER,) if policy.connect_ports else ())),
        write=(*_SYSTEM_WRITE, *policy.write),
        connect_ports=policy.connect_ports,
    )


def _limit(which: int, value: int, *, grace: int = 0) -> None:
    ceiling = value + grace
    _, hard = resource.getrlimit(which)
    if hard != resource.RLIM_INFINITY:
        ceiling = min(ceiling, hard)
    resource.setrlimit(which, (min(value, ceiling), ceiling))


def main() -> None:
    apply(Policy.parse(sys.argv[1]))
    # Python ignores SIGPIPE and SIGXFSZ, and an ignored signal stays ignored in the program that
    # follows. Programs rely on the first; without the second, a write past the limit is an
    # ordinary error that git reports in words.
    signal.signal(signal.SIGPIPE, signal.SIG_DFL)
    os.execv(sys.argv[2], sys.argv[2:])  # noqa: S606 - replacing this process is the point


if __name__ == "__main__":
    main()

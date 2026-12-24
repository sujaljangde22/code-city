"""Stands in for the engine: `python fake_engine.py MODE TASK` behaves, or misbehaves, as told.

It runs through the real child, so the sandbox, the pipe and the protocol are the real ones.
"""

from __future__ import annotations

import ctypes
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

import samples

from codecity.engine.git import GitRepo
from codecity.engine.model import AnalysisError, ChunkEvent, ProgressEvent
from codecity.worker import child

MODE = sys.argv[1]


def analyze(git_dir, *, owner, name, options, on_event, predictor) -> bytes:
    head = GitRepo(git_dir).resolve("HEAD")
    on_event(ProgressEvent("history", 0.1, "Reading history"))
    match MODE:
        case "crash":
            ctypes.string_at(0)
        case "killed":
            os.kill(os.getpid(), signal.SIGKILL)
        case "memory":
            raise MemoryError
        case "bug":
            raise ValueError("a private text")
        case "too_many_commits":
            raise AnalysisError("too_many_commits", "This repository has too many commits.")
        case "cpu":
            while True:
                pass
        case "hang":
            # A grandchild in the same session, which must not survive either.
            sleeper = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(600)"])
            on_event(ProgressEvent("parse", 0.2, f"pids {os.getpid()} {sleeper.pid}"))
            time.sleep(600)
        case "environment":
            on_event(ProgressEvent("parse", 0.2, " ".join(sorted(os.environ))))
    print("a stray print does not disturb the protocol")
    on_event(ChunkEvent("skeleton", None, samples.skeleton(owner, name, head)))
    on_event(ProgressEvent("parse", 0.5, "Parsing"))
    on_event(ChunkEvent("district", 1, samples.district(1)))
    if MODE == "slow":
        time.sleep(600)
    on_event(ChunkEvent("district", 0, samples.district(0)))
    return samples.city(owner if MODE != "other_repo" else "someone", name, head)


if __name__ == "__main__":
    if MODE == "garbage":
        sys.stdout.buffer.write(os.urandom(100_000))
    elif MODE == "flood":
        while True:
            sys.stdout.buffer.write(b"R\xff\xff\xff\xff" + b"x" * 65536)
    elif MODE == "silent":
        pass
    else:
        child.main(analyze)

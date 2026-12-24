"""Measures `codecity analyze` on bare clones and prints Markdown tables. Not a test.

    python tests/engine/bench.py [--runs N] [--workers N] <clone.git>...

Wall and CPU time are medians over the runs; the stages are those of the last run. Memory is the
largest sum of resident sizes over the process and all its descendants (parser workers and git),
sampled every 50 ms, so short peaks can be missed.
"""

from __future__ import annotations

import argparse
import gzip
import resource
import statistics
import subprocess
import sys
import tempfile
import time
from collections import defaultdict
from pathlib import Path
from typing import NamedTuple

from codecity.engine.classify import is_generated
from codecity.engine.format import read
from codecity.engine.git import GitRepo
from codecity.engine.history import read_history
from codecity.engine.model import AnalyzeOptions
from codecity.engine.parse import kind_of
from codecity.engine.timeline import binary_files, build_timelines, choose_snapshots

STAGES = ("history", "sizes", "parse", "coupling", "encode")


class Run(NamedTuple):
    wall: float
    cpu: float
    memory: int


def tree_memory(root: int) -> int:
    """Resident bytes of a process and everything below it."""
    listing = subprocess.run(["ps", "-axo", "pid=,ppid=,rss="], capture_output=True, text=True, check=True)
    children: dict[int, list[int]] = defaultdict(list)
    resident = {}
    for line in listing.stdout.splitlines():
        pid, parent, kilobytes = map(int, line.split())
        children[parent].append(pid)
        resident[pid] = kilobytes * 1024
    total, pending = 0, [root]
    while pending:
        pid = pending.pop()
        total += resident.get(pid, 0)
        pending += children[pid]
    return total


def measure(clone: Path, output: Path, workers: int) -> Run:
    owner, name = clone.stem.split("__")
    command = [sys.executable, "-m", "codecity.engine.cli", "analyze", str(clone)]
    command += ["--owner", owner, "--name", name, "-o", str(output), "--workers", str(workers), "-q"]
    before = resource.getrusage(resource.RUSAGE_CHILDREN)
    started = time.perf_counter()
    peak = 0
    with subprocess.Popen(command) as process:
        while process.poll() is None:
            peak = max(peak, tree_memory(process.pid))
            time.sleep(0.05)
    if process.returncode:
        raise SystemExit(f"{clone.stem}: analysis failed")
    wall = time.perf_counter() - started
    after = resource.getrusage(resource.RUSAGE_CHILDREN)
    return Run(wall, after.ru_utime + after.ru_stime - before.ru_utime - before.ru_stime, peak)


def parses(clone: Path) -> tuple[int, int]:
    """(distinct blobs, versions a parser without a cache would read) over all files of the city."""
    history = read_history(GitRepo(clone))
    snapshots = choose_snapshots(len(history.mainline), AnalyzeOptions().max_snapshots)
    binary = binary_files(history)
    distinct, naive = set(), 0
    for file_id, timeline in build_timelines(history, snapshots).items():
        if file_id not in binary and not is_generated(history.files[file_id].path):
            for path, blob, mask in timeline.spans(len(snapshots)):
                distinct.add((blob, kind_of(path)))
                naive += mask.bit_count()
    return len(distinct), naive


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("clones", nargs="+", type=Path)
    parser.add_argument("--runs", type=int, default=3)
    parser.add_argument("--workers", type=int, default=3)
    arguments = parser.parse_args()
    work, speed = [], []
    with tempfile.TemporaryDirectory() as directory:
        for clone in arguments.clones:
            output = Path(directory) / "city.bin"
            runs = [measure(clone, output, arguments.workers) for _ in range(arguments.runs)]
            data = output.read_bytes()
            meta = read(data).meta
            counts, timings = meta["counts"], meta["timingsMs"]
            distinct, naive = parses(clone)
            name = clone.stem.replace("__", "/")
            snapshots = min(counts["mainline"], AnalyzeOptions().max_snapshots)
            sizes = [counts["commits"], counts["mainline"], counts["files"], snapshots, distinct, naive]
            work.append([name, *(f"{size:,}" for size in sizes), f"{naive / distinct:.1f}x"])
            speed.append(
                [
                    name,
                    f"{statistics.median(run.wall for run in runs):.1f}",
                    f"{statistics.median(run.cpu for run in runs):.1f}",
                    *(f"{timings[stage] / 1000:.2f}" for stage in STAGES),
                    f"{max(run.memory for run in runs) / 1e6:.0f}",
                    f"{len(data) / 1000:,.0f}",
                    f"{len(gzip.compress(data, 6)) / 1000:,.0f}",
                ]
            )
            print(f"{name}: " + ", ".join(f"{run.wall:.2f} s" for run in runs), file=sys.stderr)
    show(["commits", "main line", "files", "snapshots", "blobs read once", "file versions", "saved"], work)
    show(["wall s", "CPU s", *STAGES, "peak MB", "raw KB", "gzip KB"], speed)


def show(columns: list[str], rows: list[list[str]]) -> None:
    print("\n| repository | " + " | ".join(columns) + " |")
    print("|---|" + "--:|" * len(columns))
    for row in rows:
        print("| " + " | ".join(row) + " |")


if __name__ == "__main__":
    main()

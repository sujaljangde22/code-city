"""Command line: `codecity analyze <git_dir> ...` and `codecity inspect <city.bin>`."""

from __future__ import annotations

import argparse
import sys
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path

import numpy as np
import numpy.typing as npt

from codecity.engine.analyze import analyze
from codecity.engine.format import Container, FormatError, read
from codecity.engine.model import (
    NONE,
    AnalysisError,
    AnalyzeOptions,
    ChunkEvent,
    Event,
    FileFlag,
    Lang,
)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="codecity", description="Turn a repository's history into a city.")
    commands = parser.add_subparsers(dest="command", required=True)

    run = commands.add_parser("analyze", help="analyse a bare clone")
    run.add_argument("git_dir", type=Path)
    run.add_argument("--owner", required=True)
    run.add_argument("--name", required=True)
    run.add_argument("-o", "--output", type=Path, required=True)
    run.add_argument("--workers", type=int, default=0, help="processes to use (0 = automatic)")
    run.add_argument("-q", "--quiet", action="store_true", help="no progress on stderr")

    show = commands.add_parser("inspect", help="summarise a city file")
    show.add_argument("file", type=Path)
    show.add_argument("--top", type=int, default=10, help="rows per list")

    arguments = parser.parse_args(argv)
    try:
        if arguments.command == "analyze":
            return _analyze(arguments)
        print(describe(read(arguments.file.read_bytes()), arguments.top))
    except (AnalysisError, FormatError, OSError) as error:
        print(f"codecity: {error}", file=sys.stderr)
        return 1
    return 0


def _analyze(arguments: argparse.Namespace) -> int:
    data = analyze(
        arguments.git_dir,
        owner=arguments.owner,
        name=arguments.name,
        options=AnalyzeOptions(parse_workers=arguments.workers),
        on_event=None if arguments.quiet else _print_event,
    )
    arguments.output.parent.mkdir(parents=True, exist_ok=True)
    temporary = arguments.output.with_name(f"{arguments.output.name}.tmp")
    temporary.write_bytes(data)
    temporary.replace(arguments.output)
    return 0


def _print_event(event: Event) -> None:
    if isinstance(event, ChunkEvent):
        what = "skeleton" if event.district is None else f"district {event.district}"
        print(f"      {what}: {len(event.data):,} bytes", file=sys.stderr)
    else:
        print(f"{event.fraction:4.0%}  {event.message}", file=sys.stderr)


def describe(city: Container, top: int = 10) -> str:
    """A readable summary of a full container."""
    if city.partial:
        raise FormatError("a streaming chunk, not a full city")
    paths = _paths(city)
    meta, files, coupling = city.meta, city["FILE"], city["COUP"]
    repo = meta["repo"]
    times = city["SNAP"]["time"]
    lines = [
        f"{repo['owner']}/{repo['name']} at {repo['head'][:12]} ({repo['branch'] or 'detached'})",
        f"{len(times)} snapshots, {_date(times[0])} to {_date(times[-1])}",
        "counts:  " + ", ".join(f"{key} {value:,}" for key, value in meta["counts"].items()),
        "timings: " + ", ".join(f"{key} {value:,} ms" for key, value in meta["timingsMs"].items()),
        f"imports: {len(city['IMPT']['src']):,} rows, coupled pairs: {len(coupling['a']):,}",
        *(f"warning: {text}" for text in meta["warnings"]),
    ]
    languages = Counter(Lang(value).name.lower() for value in files["lang"].tolist())
    lines.append("languages: " + ", ".join(f"{name} {count:,}" for name, count in languages.most_common()))

    lines.append("\ndistricts")
    folders = _folder_paths(city)
    for folder, count in zip(city["DIST"]["dir"], city["DIST"]["fileCount"], strict=True):
        lines.append(f"  {count:>6,} files  {folders[folder] or '(root)'}")

    lines.append("\nbiggest files at HEAD, in lines")
    loc = _last_loc(city)
    for row in np.argsort(-loc, kind="stable")[:top]:
        lines.append(f"  {loc[row]:>8,}  {paths[row]}")

    lines.append("\nmost bug fixes")
    fixes = _row_sums(city["HEAT"]["offsets"], city["HEAT"]["fixes"])
    for row in np.argsort(-fixes, kind="stable")[:top]:
        gone = "" if files["flags"][row] & FileFlag.ALIVE else "  (deleted)"
        lines.append(f"  {fixes[row]:>8,}  {paths[row]}{gone}")

    hidden = np.flatnonzero(coupling["kind"] == 1)
    lines.append(f"\nstrongest hidden couplings (of {len(hidden):,}; no import between the files)")
    for pair in hidden[np.argsort(-coupling["strength"][hidden].astype(np.int64), kind="stable")][:top]:
        strength = coupling["strength"][pair] / 0xFFFF
        a, b = paths[coupling["a"][pair]], paths[coupling["b"][pair]]
        lines.append(f"  {strength:>7.0%}  {coupling['together'][pair]:>4} times  {a}  <->  {b}")
    return "\n".join(lines).encode("utf-8", "replace").decode()


def _date(time: int) -> str:
    return datetime.fromtimestamp(int(time), UTC).date().isoformat()


def _folder_paths(city: Container) -> list[str]:
    folders: list[str] = []
    for parent, name in zip(city["DIRS"]["parent"], city["DIRS"]["name"], strict=True):
        above = "" if parent == NONE else folders[parent]
        folders.append(f"{above}/{city.strings[name]}".lstrip("/"))
    return folders


def _paths(city: Container) -> list[str]:
    folders = _folder_paths(city)
    columns = zip(city["FILE"]["dir"], city["FILE"]["name"], strict=True)
    return [f"{folders[folder]}/{city.strings[name]}".lstrip("/") for folder, name in columns]


def _last_loc(city: Container) -> npt.NDArray[np.int64]:
    time = city["TIME"]
    last = time["loc"][time["offsets"][1:].astype(np.int64) - 1].astype(np.int64)
    last[last == NONE] = 0
    return last


def _row_sums(offsets: npt.NDArray[np.uint32], values: npt.NDArray[np.uint16]) -> npt.NDArray[np.int64]:
    totals = np.zeros(len(values) + 1, np.int64)
    np.cumsum(values, out=totals[1:])
    ends = offsets.astype(np.int64)
    return totals[ends[1:]] - totals[ends[:-1]]


if __name__ == "__main__":
    sys.exit(main())

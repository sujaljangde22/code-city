"""Builds the cities that ship with the web app: `python -m codecity.preload`.

Reads bare clones and writes `<owner>__<name>.bin` and `index.json` as docs/API.md describes under
"Static mode". The same clones give the same files, except for the times at which they were made.
"""

from __future__ import annotations

import argparse
import json
import logging
import time
from collections.abc import Callable, Sequence
from pathlib import Path

from codecity.engine.analyze import analyze
from codecity.engine.format import read
from codecity.ml.predict import load_predictor
from codecity.server.cities import CitySummary

log = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[3]
CLONES = ROOT / ".cache" / "clones"
OUTPUT = ROOT / "web" / "public" / "cities"
CITIES = (
    "pallets/flask",
    "psf/requests",
    "expressjs/express",
    "vuejs/core",
    "django/django",
    "sujaljangde22/one-more-loop",
)


def preload(
    clones: Path, output: Path, repos: Sequence[str] = CITIES, clock: Callable[[], float] = time.time
) -> list[CitySummary]:
    """Build every city, in the order the index lists them. The index is written last, so it never
    names a file that is not there yet."""
    output.mkdir(parents=True, exist_ok=True)
    index = []
    for repo in repos:
        stem = repo.replace("/", "__")
        owner, name = repo.split("/")
        data = analyze(
            clones / f"{stem}.git", owner=owner, name=name, predictor=load_predictor(), clock=clock
        )
        _write(output / f"{stem}.bin", data)
        index.append(_summary(data, f"/cities/{stem}.bin"))
        log.info("%-32s %9d bytes, %d files", repo, len(data), index[-1]["files"])
    _write(output / "index.json", json.dumps({"cities": index}, indent=1).encode() + b"\n")
    return index


def _summary(data: bytes, url: str) -> CitySummary:
    city = read(data)
    repo, counts, times = city.meta["repo"], city.meta["counts"], city["SNAP"]["time"]
    return CitySummary(
        owner=repo["owner"],
        name=repo["name"],
        sha=repo["head"],
        engine=city.meta["engine"],
        url=url,
        bytes=len(data),
        files=counts["files"],
        commits=counts["commits"],
        firstCommit=int(times[0]),
        lastCommit=int(times[-1]),
        analysedAt=city.meta["generatedAt"],
    )


def _write(path: Path, data: bytes) -> None:
    partial = path.with_name(f"{path.name}.tmp")
    partial.write_bytes(data)
    partial.replace(path)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    parser = argparse.ArgumentParser(prog="python -m codecity.preload", description=__doc__)
    parser.add_argument("--clones", type=Path, default=CLONES, help="folder with <owner>__<name>.git")
    parser.add_argument("--output", type=Path, default=OUTPUT)
    arguments = parser.parse_args()
    preload(arguments.clones, arguments.output)


if __name__ == "__main__":
    main()

"""Runs the whole analysis: a bare clone in, a CCTY container out."""

from __future__ import annotations

import time
from collections import defaultdict, deque
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from codecity import __version__
from codecity.engine.blobs import BlobKey, ParseCache, parse_blobs
from codecity.engine.city import City, CityFile, encode_district, encode_skeleton, write_city
from codecity.engine.classify import is_generated
from codecity.engine.coupling import coupled_pairs
from codecity.engine.districts import plan_districts
from codecity.engine.facts import file_facts
from codecity.engine.format import displayable
from codecity.engine.git import GitRepo
from codecity.engine.history import read_history
from codecity.engine.imports import Span, resolve_imports
from codecity.engine.model import (
    AnalysisError,
    AnalyzeOptions,
    ChunkEvent,
    History,
    OnEvent,
    Predictor,
    ProgressEvent,
    Stage,
)
from codecity.engine.parse import kind_of
from codecity.engine.timeline import binary_files, build_timelines, choose_snapshots
from codecity.engine.workers import worker_count

_DEFAULTS = AnalyzeOptions()
# Where each stage ends, as a fraction of the whole. Cloning is done by the caller.
_ENDS: dict[Stage, float] = {
    "clone": 0.0,
    "history": 0.35,
    "sizes": 0.4,
    "parse": 0.9,
    "coupling": 0.94,
    "predict": 0.97,
    "encode": 1.0,
}
_STEP = 0.01  # smallest progress worth an event


class _Run:
    """Progress events and stage timings."""

    def __init__(self, on_event: OnEvent | None, clock: Callable[[], float]) -> None:
        self.emit = on_event or (lambda event: None)
        self.clock = clock
        self.timings: dict[str, int] = {}
        self._reported = -1.0

    @contextmanager
    def stage(self, stage: Stage, message: str) -> Iterator[Callable[[float], None]]:
        """Yields a function that reports how much of the stage is done, from 0 to 1."""
        stages = list(_ENDS)
        start, end = _ENDS[stages[stages.index(stage) - 1]], _ENDS[stage]

        def report(done: float) -> None:
            fraction = start + (end - start) * done
            if fraction >= self._reported + _STEP or done in (0, 1):
                self._reported = max(self._reported, fraction)
                self.emit(ProgressEvent(stage, self._reported, message))

        began = self.clock()
        report(0)
        yield report
        report(1)
        self.timings[stage] = round((self.clock() - began) * 1000)


def analyze(
    git_dir: Path,
    *,
    owner: str,
    name: str,
    options: AnalyzeOptions = _DEFAULTS,
    on_event: OnEvent | None = None,
    predictor: Predictor | None = None,
    clock: Callable[[], float] = time.time,
) -> bytes:
    """Analyse a bare clone and return the finished city.

    `on_event` receives progress, then the skeleton as soon as every plot is known, then one chunk
    per district as it finishes parsing. The result depends only on the repository, the options and
    `clock`, which supplies `generatedAt` and the timings. Raises `AnalysisError`.
    """
    run = _Run(on_event, clock)
    repo = GitRepo(git_dir)
    cache = ParseCache()
    workers = worker_count(options.parse_workers)

    with run.stage("history", "Reading history") as report:
        history = read_history(repo, max_commits=options.max_commits, workers=workers, on_progress=report)
        snapshots = choose_snapshots(len(history.mainline), options.max_snapshots)

    with run.stage("sizes", "Measuring files"):
        city, sizes, counts, warnings = _plan_city(repo, history, snapshots, options)
    meta: dict[str, Any] = {
        "engine": __version__,
        "repo": {"owner": owner, "name": name, "head": history.head, "branch": displayable(history.branch)},
        "generatedAt": int(clock()),
        "counts": counts,
        "params": {
            "maxSnapshots": options.max_snapshots,
            "couplingMaxFiles": options.coupling_max_files,
            "couplingMinTogether": options.coupling_min_together,
            "couplingMinStrength": options.coupling_min_strength,
        },
        "timingsMs": run.timings,
        "warnings": warnings,
    }
    run.emit(ChunkEvent("skeleton", None, encode_skeleton(city, meta)))

    spans = [
        Span(file.timeline.file_id, *span)
        for file in city.files
        for span in file.timeline.spans(len(snapshots))
    ]
    with run.stage("parse", "Parsing files") as report:
        progress = _DistrictProgress(city)
        batches = parse_blobs(
            repo, progress.keys, sizes, cache, max_blob_bytes=options.max_blob_bytes, workers=workers
        )
        for batch in batches:
            for district in progress.finished_by(batch):
                run.emit(ChunkEvent("district", district, encode_district(city, district, cache)))
            report(len(cache) / len(progress.keys))
        imports = resolve_imports(spans, cache)
    unread = sum(size > options.max_blob_bytes for size in sizes.values())
    if unread:
        warnings.append(f"{unread} file versions over {options.max_blob_bytes:,} bytes were not parsed.")

    with run.stage("coupling", "Finding files that change together"):
        pairs = coupled_pairs(
            history.commits,
            {file.timeline.file_id for file in city.files},
            max_files=options.coupling_max_files,
            min_together=options.coupling_min_together,
            min_strength=options.coupling_min_strength,
        )

    prediction = None
    if predictor is not None:
        with run.stage("predict", "Scoring files"):
            prediction = predictor(history, file_facts(repo, history, options=options, cache=cache))
            meta["prediction"] = prediction.meta

    with run.stage("encode", "Writing the city"):
        writer = write_city(city, cache, imports, pairs, prediction)
    writer.meta(meta)
    return writer.finish()


def _plan_city(
    repo: GitRepo, history: History, snapshots: list[int], options: AnalyzeOptions
) -> tuple[City, dict[str, int], dict[str, int], list[str]]:
    """Which files the city has, where they stand and how much land they need."""
    timelines = build_timelines(history, snapshots)
    binary = binary_files(history)
    generated = {file.id for file in history.files if is_generated(file.path)} - binary
    text = [file.id for file in history.files if file.id not in binary and file.id not in generated]
    shown = [file_id for file_id in text if file_id in timelines]
    blobs = {i: [blob for _, blob in timelines[i].blobs if blob is not None] for i in shown}
    sizes = repo.sizes({blob for versions in blobs.values() for blob in versions})
    largest = {i: max(sizes[blob] for blob in versions) for i, versions in blobs.items()}

    warnings = []
    if len(text) > len(shown):
        warnings.append(
            f"{len(text) - len(shown):,} files existed only between two snapshots and are not shown."
        )
    chosen = sorted(shown, key=lambda i: (-largest[i], i))[: options.max_files]
    if len(shown) > len(chosen):
        warnings.append(f"Only the {len(chosen):,} largest of {len(shown):,} files are shown.")
    if not chosen:
        raise AnalysisError("empty_repo", "The repository has no text files to show.")

    # Two files can end at one path: the first was deleted there before the second was renamed to it.
    at_path: dict[str, deque[int]] = defaultdict(deque)
    for file_id in sorted(chosen):
        at_path[history.files[file_id].path].append(file_id)
    districts = plan_districts(history.files[file_id].path for file_id in chosen)
    files = []
    for path in (path for district in districts for path in district.paths):
        file_id = at_path[path].popleft()
        files.append(CityFile(path, timelines[file_id], largest[file_id]))
    counts = {
        "commits": repo.count_commits(history.head),
        "mainline": len(history.mainline),
        "files": len(files),
        "authors": len(history.authors),
        "excludedBinary": len(binary),
        "excludedGenerated": len(generated),
        "excludedByLimit": len(shown) - len(chosen),
    }
    return City(history, snapshots, districts, files), sizes, counts, warnings


class _DistrictProgress:
    """Tells when all blobs of a district are parsed. A blob can belong to several districts."""

    def __init__(self, city: City) -> None:
        self._waiting: dict[BlobKey, set[int]] = defaultdict(set)
        self._left = [0] * len(city.districts)
        for district, rows in enumerate(city.district_ranges):
            for row in rows:
                for _, path, blob in city.files[row].timeline.versions():
                    if blob is None:
                        continue
                    waiting = self._waiting[blob, kind_of(path)]
                    if district not in waiting:
                        waiting.add(district)
                        self._left[district] += 1
        self.keys = list(self._waiting)

    def finished_by(self, batch: list[BlobKey]) -> Iterator[int]:
        for key in batch:
            for district in sorted(self._waiting.pop(key)):
                self._left[district] -= 1
                if not self._left[district]:
                    yield district

"""Build the dataset: `python -m codecity.ml.dataset`.

Picks the repositories by the rules in docs/ML_PROTOCOL.md, then writes one file per
(repository, cutoff) under data/ml/. Everything is cached, so a second run takes seconds. Once the
manifest exists its commits are pinned: a rerun rebuilds the same data, not today's.
"""

from __future__ import annotations

import hashlib
import json
import logging
import time
from collections.abc import Iterator
from concurrent.futures import ProcessPoolExecutor
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path

import numpy as np
import numpy.typing as npt

from codecity.engine.blobs import ParseCache
from codecity.engine.facts import file_facts
from codecity.engine.git import GitRepo
from codecity.engine.history import read_history
from codecity.engine.model import AnalyzeOptions, History
from codecity.ml.features import FeatureTable, candidates, feature_table
from codecity.ml.labels import fixed_files, is_focused_fix, tree_at
from codecity.ml.protocol import (
    FIX_LOOKBACK,
    HORIZON,
    MAX_CLOCK_LAG,
    MAX_FIX_FILES,
    MAX_LAGGING_SHARE,
    MIN_CANDIDATES,
    MIN_FIXES,
    MIN_HISTORY,
    TEST_CUTOFFS,
    TRAIN_CUTOFFS,
)
from codecity.ml.repos import LANGUAGES, PRELOADED, QUOTAS, CloneRejected, clone_dir, draw_order, ensure_clone
from codecity.ml.timeline import lagging_share, landed_by, landing_times

log = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[4]
CLONES = ROOT / ".cache" / "clones"
DATA = ROOT / "data" / "ml"
MANIFEST = Path(__file__).with_name("manifest.json")
PROCESSES = 3
CLONING_LANGUAGES = 2  # at most two clones at once
ONE_WORKER = AnalyzeOptions(parse_workers=1)  # repositories are the unit of parallelism here

Labels = npt.NDArray[np.bool_]


@dataclass(frozen=True, slots=True)
class RepoEntry:
    name: str
    language: str
    split: str  # train, test, or preloaded (looked at on the side, never trained on)
    head: str
    root: str  # first mainline commit
    clone_mb: int
    fixes_before_test: int
    candidates_before_test: int


@dataclass(frozen=True, slots=True)
class Rejected:
    name: str
    language: str
    reason: str


@dataclass(frozen=True, slots=True)
class Manifest:
    repos: list[RepoEntry]
    rejected: list[Rejected]

    def of(self, split: str) -> list[RepoEntry]:
        return [entry for entry in self.repos if entry.split == split]


@dataclass(frozen=True, slots=True)
class Example:
    """All candidates of one repository at one cutoff."""

    repo: str
    cutoff: int
    table: FeatureTable
    labels: Labels
    labels_any_size: Labels  # secondary analysis: fixes of any size count


def visible_history(repo: GitRepo, full: History, cutoff: int) -> History | None:
    """The history as it stood at the cutoff, or None if the project had not started."""
    count = landed_by(landing_times(full.mainline), cutoff)
    return read_history(repo, rev=full.mainline[count - 1].sha, workers=1) if count else None


def build_example(
    name: str, repo: GitRepo, full: History, cutoff: int, parsed: ParseCache | None = None
) -> Example | None:
    """`parsed` only saves time: it maps a blob to facts about that blob."""
    past = visible_history(repo, full, cutoff)
    if past is None:
        return None
    table = feature_table(past, file_facts(repo, past, options=ONE_WORKER, cache=parsed))
    landing = landing_times(full.mainline)
    start, stop = landed_by(landing, cutoff), landed_by(landing, cutoff + HORIZON)
    tree = tree_at(full, start)
    unknown = [path for path in table.paths if path not in tree]
    if unknown:
        raise ValueError(f"{name}: {len(unknown)} candidates are not in the later history, e.g. {unknown[0]}")

    def labels(max_files: int | None) -> Labels:
        fixed = fixed_files(full, start, stop, max_files)
        return np.array([tree[path] in fixed for path in table.paths], dtype=np.bool_)

    return Example(name, cutoff, table, labels(MAX_FIX_FILES), labels(None))


def survey(name: str, language: str, split: str) -> RepoEntry | Rejected:
    """Apply the eligibility rules, looking only at what was known at the first test cutoff."""
    try:
        clone = ensure_clone(name, CLONES)
    except CloneRejected as rejection:
        return Rejected(name, language, str(rejection))
    repo = GitRepo(clone.path)
    full = read_history(repo, rev=clone.head, workers=1)
    lagging = lagging_share(full.mainline, MAX_CLOCK_LAG)
    if lagging > MAX_LAGGING_SHARE:
        return Rejected(name, language, f"{lagging:.1%} of mainline dates are out of order by over 30 days")
    before = visible_history(repo, full, TEST_CUTOFFS[0])
    if before is None:
        return Rejected(name, language, "no history before the first test cutoff")
    landing = landing_times(before.mainline)
    start = landed_by(landing, TEST_CUTOFFS[0] - FIX_LOOKBACK)
    fixes = sum(commit.mainline_index >= start and is_focused_fix(commit) for commit in before.commits)
    if fixes < MIN_FIXES:
        return Rejected(name, language, f"{fixes} fix commits in the 24 months before the first test cutoff")
    count = len(candidates(file_facts(repo, before, options=ONE_WORKER)))
    if count < MIN_CANDIDATES:
        return Rejected(name, language, f"{count} candidate files at the first test cutoff")
    root = full.mainline[0].sha
    return RepoEntry(name, language, split, clone.head, root, clone.bytes >> 20, fixes, count)


def _draw(language: str) -> Manifest:
    """Walk one language's pool: the first eligible repositories are for test, the next for training."""
    quota = QUOTAS[language]
    splits = iter(["test"] * quota["test"] + ["train"] * quota["train"])
    drawn = Manifest([], [])
    split = next(splits, None)
    for name in draw_order(language):
        if split is None:
            break
        result = survey(name, language, split)
        log.info("%s", result)
        if isinstance(result, Rejected):
            drawn.rejected.append(result)
        else:
            drawn.repos.append(result)
            split = next(splits, None)
    return drawn


def select_repositories() -> Manifest:
    with ProcessPoolExecutor(CLONING_LANGUAGES) as pool:
        parts = list(pool.map(_draw, LANGUAGES))
        side = list(pool.map(survey, PRELOADED, ["-"] * len(PRELOADED), ["preloaded"] * len(PRELOADED)))
    manifest = Manifest([r for p in parts for r in p.repos], [r for p in parts for r in p.rejected])
    manifest.repos.extend(r for r in side if isinstance(r, RepoEntry))
    manifest.rejected.extend(r for r in side if isinstance(r, Rejected))
    return manifest


def load_manifest() -> Manifest:
    data = json.loads(MANIFEST.read_text(encoding="utf-8"))
    return Manifest([RepoEntry(**r) for r in data["repos"]], [Rejected(**r) for r in data["rejected"]])


# Engine modules that neither read history nor compute facts, so a change there keeps the dataset valid.
_WITHOUT_EFFECT = {"analyze.py", "city.py", "cli.py", "districts.py", "format.py"}


def code_digest() -> str:
    """Identifies the code the numbers came from; cached examples from other code are rebuilt."""
    package = Path(__file__).resolve().parents[1]
    sources = [
        *(p for p in sorted((package / "engine").glob("*.py")) if p.name not in _WITHOUT_EFFECT),
        *(
            package / "ml" / f"{name}.py"
            for name in ("dataset", "features", "labels", "protocol", "timeline")
        ),
    ]
    digest = hashlib.sha256()
    for source in sources:
        digest.update(source.name.encode() + b"\0" + source.read_bytes() + b"\0")
    return digest.hexdigest()[:16]


def example_path(repo: str, cutoff: int) -> Path:
    month = datetime.fromtimestamp(cutoff, UTC).strftime("%Y-%m")
    return DATA / "examples" / repo.replace("/", "__") / f"{month}.npz"


def save_example(example: Example, path: Path, key: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    partial = path.with_suffix(".tmp.npz")
    np.savez_compressed(
        partial,
        key=key,
        file_ids=np.array(example.table.file_ids, dtype=np.int64),
        paths=np.array(example.table.paths, dtype=np.str_),
        raw=example.table.raw,
        x=example.table.x,
        labels=example.labels,
        labels_any_size=example.labels_any_size,
    )
    partial.rename(path)


def load_example(repo: str, cutoff: int) -> Example:
    with np.load(example_path(repo, cutoff), allow_pickle=False) as data:
        table = FeatureTable(
            tuple(data["file_ids"].tolist()), tuple(data["paths"].tolist()), data["raw"], data["x"]
        )
        return Example(repo, cutoff, table, data["labels"], data["labels_any_size"])


def _cached_key(path: Path) -> str | None:
    if not path.exists():
        return None
    with np.load(path, allow_pickle=False) as data:
        return str(data["key"])


def extract(entry: RepoEntry, key: str) -> list[tuple[int, int, int]]:
    """Build the missing examples of one repository; returns (cutoff, candidates, positives)."""
    cutoffs = TRAIN_CUTOFFS if entry.split == "train" else TEST_CUTOFFS
    key = f"{key}:{entry.head}"
    stale = [c for c in cutoffs if _cached_key(example_path(entry.name, c)) != key]
    if stale:
        repo = GitRepo(clone_dir(CLONES, entry.name))
        full = read_history(repo, rev=entry.head, workers=1)
        parsed = ParseCache()
        begun = int(landing_times(full.mainline)[0])
        for cutoff in stale:
            example_path(entry.name, cutoff).unlink(missing_ok=True)
            if entry.split == "train" and cutoff - begun < MIN_HISTORY:
                continue
            example = build_example(entry.name, repo, full, cutoff, parsed)
            if example is not None:
                save_example(example, example_path(entry.name, cutoff), key)
    return [
        (cutoff, len(example.labels), int(example.labels.sum()))
        for cutoff in cutoffs
        if example_path(entry.name, cutoff).exists()
        for example in [load_example(entry.name, cutoff)]
    ]


def load_split(manifest: Manifest, split: str) -> Iterator[Example]:
    """The examples of a split that the protocol admits."""
    for entry in manifest.of(split):
        for cutoff in TRAIN_CUTOFFS if split == "train" else TEST_CUTOFFS:
            if example_path(entry.name, cutoff).exists():
                example = load_example(entry.name, cutoff)
                if split != "train" or len(example.labels) >= MIN_CANDIDATES:
                    yield example


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", datefmt="%H:%M:%S")
    started = time.perf_counter()
    if MANIFEST.exists():
        manifest = load_manifest()
        for entry in manifest.repos:
            ensure_clone(entry.name, CLONES)
    else:
        manifest = select_repositories()
        MANIFEST.write_text(json.dumps(asdict(manifest), indent=1) + "\n", encoding="utf-8")
    digest = code_digest()
    with ProcessPoolExecutor(PROCESSES) as pool:
        results = pool.map(extract, manifest.repos, [digest] * len(manifest.repos))
        for entry, rows in zip(manifest.repos, results, strict=True):
            for cutoff, files, positives in rows:
                day = datetime.fromtimestamp(cutoff, UTC).date()
                # Test positives are part of the result, so they are not shown before the evaluation.
                shown = positives if entry.split == "train" else "-"
                log.info("%-9s %-32s %s %5d files %5s positive", entry.split, entry.name, day, files, shown)
    log.info("dataset %s ready in %.0f s", digest, time.perf_counter() - started)


if __name__ == "__main__":
    main()

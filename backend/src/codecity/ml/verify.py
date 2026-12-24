"""Look for leaks in the real dataset: `python -m codecity.ml.verify`.

For every test pair, copies only the commits up to the cutoff into an empty repository, computes the
features there, and compares them byte for byte with the dataset. In that copy the future does not exist.
"""

from __future__ import annotations

import logging
import subprocess
import tempfile
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from codecity.engine.facts import file_facts
from codecity.engine.git import GitRepo
from codecity.engine.history import read_history
from codecity.ml.dataset import (
    CLONES,
    ONE_WORKER,
    PROCESSES,
    Example,
    load_example,
    load_manifest,
    visible_history,
)
from codecity.ml.features import FeatureTable, feature_table
from codecity.ml.protocol import TEST_CUTOFFS
from codecity.ml.repos import clone_dir

log = logging.getLogger(__name__)


def copy_until(source: Path, commit: str, target: Path) -> None:
    """A bare repository holding `commit`, its ancestors, and no other object."""
    subprocess.run(["git", "init", "--quiet", "--bare", str(target)], check=True)
    with subprocess.Popen(
        ["git", "-C", str(source), "pack-objects", "--revs", "--stdout", "--quiet", "--threads=1"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
    ) as pack:
        assert pack.stdin is not None
        pack.stdin.write(f"{commit}\n".encode())
        pack.stdin.close()
        subprocess.run(
            ["git", "-C", str(target), "index-pack", "--stdin", "--threads=1"],
            stdin=pack.stdout,
            stdout=subprocess.DEVNULL,
            check=True,
        )
    if pack.returncode:
        raise subprocess.CalledProcessError(pack.returncode, "git pack-objects")
    subprocess.run(["git", "-C", str(target), "update-ref", "--no-deref", "HEAD", commit], check=True)


def same_features(a: FeatureTable, b: FeatureTable) -> bool:
    return (
        (a.file_ids, a.paths) == (b.file_ids, b.paths)
        and a.raw.tobytes() == b.raw.tobytes()
        and a.x.tobytes() == b.x.tobytes()
    )


def features_without_future(example: Example, head: str) -> FeatureTable:
    source = clone_dir(CLONES, example.repo)
    repo = GitRepo(source)
    past = visible_history(repo, read_history(repo, rev=head, workers=1), example.cutoff)
    assert past is not None
    with tempfile.TemporaryDirectory(prefix="codecity-verify-") as scratch:
        target = Path(scratch) / "past.git"
        copy_until(source, past.head, target)
        isolated = GitRepo(target)
        history = read_history(isolated, workers=1)
        return feature_table(history, file_facts(isolated, history, options=ONE_WORKER))


def check(name: str, head: str) -> list[tuple[int, bool]]:
    examples = [load_example(name, cutoff) for cutoff in TEST_CUTOFFS]
    return [(e.cutoff, same_features(e.table, features_without_future(e, head))) for e in examples]


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    entries = load_manifest().of("test")
    with ProcessPoolExecutor(PROCESSES) as pool:
        results = list(pool.map(check, [e.name for e in entries], [e.head for e in entries]))
    outcomes = [same for result in results for _, same in result]
    for entry, result in zip(entries, results, strict=True):
        log.info("%-32s %s", entry.name, " ".join("same" if same else "DIFFERENT" for _, same in result))
    log.info("%d of %d pairs are byte-identical without the future", sum(outcomes), len(outcomes))
    raise SystemExit(not all(outcomes))


if __name__ == "__main__":
    main()

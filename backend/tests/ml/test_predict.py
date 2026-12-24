from __future__ import annotations

import json
from dataclasses import replace

import numpy as np
from ml_support import RepoBuilder

from codecity.engine.facts import file_facts
from codecity.engine.git import GitRepo
from codecity.engine.history import read_history
from codecity.engine.model import Commit, FileChange, History
from codecity.ml.dataset import code_digest
from codecity.ml.evaluate import RESULTS
from codecity.ml.predict import ShippedPredictor, load_predictor, within_tested_range
from codecity.ml.protocol import (
    DAY,
    FIX_LOOKBACK,
    MAX_CLOCK_LAG,
    MAX_FIX_FILES,
    MIN_CANDIDATES,
    MIN_FIXES,
    MIN_HISTORY,
)

START = 1_700_000_000


def test_the_shipped_predictor_scores_exactly_the_candidates(builder: RepoBuilder) -> None:
    for name in ("a", "b", "c"):
        builder.write(f"src/{name}.py", f"def {name}():\n    return 1\n")
    builder.write("tests/test_a.py", "def test():\n    pass\n")
    builder.write("notes.md", "text\n")
    builder.commit("Start", START)
    builder.write("src/a.py", "def a():\n    return 2\n")
    builder.commit("Fix wrong value", START + 1_000)

    repo = GitRepo(builder.git_dir)
    history = read_history(repo)
    facts = file_facts(repo, history)
    predictor = load_predictor()
    prediction = predictor(history, facts)

    assert {f.path for f in facts if f.file_id in prediction.scores} == {"src/a.py", "src/b.py", "src/c.py"}
    assert all(0.0 <= score <= 1.0 and np.isfinite(score) for score in prediction.scores.values())
    assert set(prediction.meta) == {"model", "horizonDays", "cutoff", "inTrainingSet", "withinTestedRange"}
    assert prediction.meta["horizonDays"] == 180
    assert prediction.meta["cutoff"] == START + 1_000
    assert prediction.meta["inTrainingSet"] is False
    assert prediction.meta["withinTestedRange"] is False

    assert isinstance(predictor, ShippedPredictor)
    trained_here = replace(predictor, training_roots=frozenset({history.mainline[0].sha}))
    assert trained_here(history, facts).meta["inTrainingSet"] is True


def test_a_repository_without_source_files(builder: RepoBuilder) -> None:
    builder.write("README.md", "text\n")
    builder.commit("Start", START)
    repo = GitRepo(builder.git_dir)
    history = read_history(repo)
    assert load_predictor()(history, file_facts(repo, history)).scores == {}


def history_of(times: list[int], *, fixes: int, files_per_fix: int = 1) -> History:
    """A straight line of commits; the last `fixes` of them are bug fixes."""
    changes = [FileChange(i, "M", f"{i}.py", None, "b", 1, 0) for i in range(files_per_fix)]
    commits = [
        Commit(f"{i:040x}", time, 0, "", i >= len(times) - fixes, i, False, changes)
        for i, time in enumerate(times)
    ]
    return History(commits[-1].sha, "main", commits, commits, [], ["Ada"])


def test_the_tested_range_has_the_limits_of_the_protocol() -> None:
    def times(age: int, first_fix_ago: int = DAY) -> list[int]:
        """One old commit, then the fixes at one moment, then an ordinary commit now."""
        return [START - age, *[START - first_fix_ago] * (MIN_FIXES - 1), START]

    old = times(MIN_HISTORY)
    assert within_tested_range(history_of(old, fixes=MIN_FIXES), MIN_CANDIDATES)
    assert not within_tested_range(history_of(old, fixes=MIN_FIXES), MIN_CANDIDATES - 1)
    assert not within_tested_range(history_of(old, fixes=MIN_FIXES - 1), MIN_CANDIDATES)
    assert not within_tested_range(history_of(times(MIN_HISTORY - 1), fixes=MIN_FIXES), MIN_CANDIDATES)
    # Sweeping edits are not fixes to any one file, here as in the labels.
    sweeping = history_of(old, fixes=MIN_FIXES, files_per_fix=MAX_FIX_FILES + 1)
    assert not within_tested_range(sweeping, MIN_CANDIDATES)
    # Only the last 24 months count, and a commit exactly that old has already left the window.
    recent = history_of(times(2 * FIX_LOOKBACK, FIX_LOOKBACK - 1), fixes=MIN_FIXES)
    assert within_tested_range(recent, MIN_CANDIDATES)
    ancient = history_of(times(2 * FIX_LOOKBACK, FIX_LOOKBACK), fixes=MIN_FIXES)
    assert not within_tested_range(ancient, MIN_CANDIDATES)


def test_dates_out_of_order_are_outside_the_tested_range() -> None:
    behind = START - MAX_CLOCK_LAG - 1
    times = [START - MIN_HISTORY, *[START] * 199]
    times[50:52] = [behind] * 2  # exactly 1 % of the commits
    assert within_tested_range(history_of(times, fixes=MIN_FIXES), MIN_CANDIDATES)
    times[52] = behind
    assert not within_tested_range(history_of(times, fixes=MIN_FIXES), MIN_CANDIDATES)


def test_the_published_evaluation_belongs_to_this_code() -> None:
    """`evaluate` refuses models from other feature code. Here the same check guards the shipped ones."""
    assert json.loads(RESULTS.read_text(encoding="utf-8"))["codeDigest"] == code_digest()

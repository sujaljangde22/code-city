from __future__ import annotations

from dataclasses import replace

import numpy as np
from codecity.engine.facts import file_facts
from ml_support import RepoBuilder

from codecity.engine.git import GitRepo
from codecity.engine.history import read_history
from codecity.ml.predict import ShippedPredictor, load_predictor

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
    assert set(prediction.meta) == {"model", "horizonDays", "cutoff", "inTrainingSet"}
    assert prediction.meta["horizonDays"] == 180
    assert prediction.meta["cutoff"] == START + 1_000
    assert prediction.meta["inTrainingSet"] is False

    assert isinstance(predictor, ShippedPredictor)
    trained_here = replace(predictor, training_roots=frozenset({history.mainline[0].sha}))
    assert trained_here(history, facts).meta["inTrainingSet"] is True


def test_a_repository_without_source_files(builder: RepoBuilder) -> None:
    builder.write("README.md", "text\n")
    builder.commit("Start", START)
    repo = GitRepo(builder.git_dir)
    history = read_history(repo)
    assert load_predictor()(history, file_facts(repo, history)).scores == {}

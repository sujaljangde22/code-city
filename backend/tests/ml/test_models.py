from __future__ import annotations

import json
import subprocess
import sys

import numpy as np
import pytest
from ml_support import ExampleFactory
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression

from codecity.ml import train
from codecity.ml.dataset import Example, RepoEntry
from codecity.ml.features import FEATURES
from codecity.ml.metrics import random_precision
from codecity.ml.protocol import CV_VALIDATION_CUTOFFS, HORIZON, TRAIN_CUTOFFS
from codecity.ml.scoring import scorer_from_json


@pytest.fixture
def examples(make_example: ExampleFactory) -> list[Example]:
    rng = np.random.default_rng(1)
    return [
        make_example(f"o{r}/n", cutoff, rng, files=80 + 10 * r) for r in range(10) for cutoff in TRAIN_CUTOFFS
    ]


@pytest.fixture
def groups() -> list[set[str]]:
    return [{f"o{r}/n" for r in range(10) if r % 5 == fold} for fold in range(5)]


def test_exported_logistic_regression_matches_scikit_learn(examples: list[Example]) -> None:
    x = np.vstack([e.table.x for e in examples])
    y = np.concatenate([e.labels for e in examples]).astype(int)
    weight = np.concatenate(
        [np.full(len(e.labels), len(x) / (len(examples) * len(e.labels))) for e in examples]
    )
    center = np.average(x, axis=0, weights=weight)
    scale = np.sqrt(np.average((x - center) ** 2, axis=0, weights=weight))
    reference = LogisticRegression(alpha=10.0, max_iter=5_000).fit(
        (x - center) / scale, y, sample_weight=weight
    )

    scorer = scorer_from_json(
        json.loads(json.dumps(train.fit("logistic-regression", {"alpha": 10.0}, examples)))
    )
    for example in examples[:5]:
        expected = reference.predict_proba((example.table.x - center) / scale)[:, 1]
        assert scorer(example.table) == pytest.approx(expected, abs=1e-12)


def test_exported_trees_match_scikit_learn(examples: list[Example]) -> None:
    x = np.vstack([e.table.x for e in examples])
    y = np.concatenate([e.labels for e in examples]).astype(int)
    reference = HistGradientBoostingClassifier(max_iter=40, max_leaf_nodes=8, early_stopping=False).fit(x, y)
    spec = {
        "schema": 1,
        "kind": "trees",
        "features": list(FEATURES),
        "params": train.export_trees(reference),
    }
    scorer = scorer_from_json(json.loads(json.dumps(spec)))
    for example in examples[:5]:
        expected = reference.predict_proba(example.table.x)[:, 1]
        assert scorer(example.table) == pytest.approx(expected, abs=1e-12)


def test_a_model_for_other_features_is_refused(examples: list[Example]) -> None:
    spec = train.fit("logistic-regression", {"alpha": 1.0}, examples)
    with pytest.raises(ValueError, match="different features"):
        scorer_from_json({**spec, "features": ["lines"]})
    with pytest.raises(ValueError, match="schema"):
        scorer_from_json({**spec, "schema": 99})


def test_folds_keep_repositories_and_time_apart(examples: list[Example], groups: list[set[str]]) -> None:
    for held_out in groups:
        fitting, validation = train.split_fold(examples, held_out)
        assert fitting and validation
        assert not {e.repo for e in fitting} & {e.repo for e in validation}
        assert max(e.cutoff for e in fitting) + HORIZON < min(e.cutoff for e in validation)
        assert {e.cutoff for e in validation} == set(CV_VALIDATION_CUTOFFS)


def test_folds_cover_every_repository_once() -> None:
    repos = [
        RepoEntry(f"o{i}/n", "Python" if i % 2 else "JavaScript", "train", "", "", 0, 0, 0) for i in range(20)
    ]
    dealt = train.folds(repos)
    assert sorted(name for fold in dealt for name in fold) == sorted(repo.name for repo in repos)
    assert {len(fold) for fold in dealt} == {4}


@pytest.mark.parametrize(
    ("family", "params"),
    [
        ("logistic-regression", {"alpha": 10.0}),
        ("gradient-boosting", {"max_leaf_nodes": 4, "max_iter": 30, "min_samples_leaf": 50}),
    ],
)
def test_shuffled_labels_bring_the_pipeline_down_to_chance(
    examples: list[Example], groups: list[set[str]], family: str, params: dict[str, float]
) -> None:
    validation = [e for e in examples if e.cutoff in CV_VALIDATION_CUTOFFS]
    chance = float(np.mean([random_precision(e.labels) for e in validation]))
    honest = train.cross_validate(family, params, examples, groups).precision_at_20
    control = [
        train.cross_validate(family, params, train.shuffled(examples, seed), groups).precision_at_20
        for seed in range(6)
    ]
    assert honest > chance + 0.15
    assert float(np.mean(control)) == pytest.approx(chance, abs=0.04)


def test_serving_imports_neither_scikit_learn_nor_scipy() -> None:
    script = (
        "import sys; from codecity.ml.predict import load_predictor; load_predictor(); "
        "sys.exit(any(m.split('.')[0] in {'sklearn', 'scipy', 'pandas'} for m in sys.modules))"
    )
    assert subprocess.run([sys.executable, "-c", script], check=False).returncode == 0

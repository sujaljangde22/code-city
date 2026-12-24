import json

import numpy as np
import pytest
from ml_support import ExampleFactory

from codecity.ml import train
from codecity.ml.dataset import Manifest, RepoEntry
from codecity.ml.evaluate import Row, choose, paired, report, shipped_spec
from codecity.ml.protocol import TEST_CUTOFFS, TRAIN_CUTOFFS
from codecity.ml.scoring import scorer_from_json


def rows(method: str, per_repo: list[float]) -> list[Row]:
    return [Row(f"r{i}", 0, method, value, 0.5, 0.1) for i, value in enumerate(per_repo)]


CHANGED = [0.50, 0.40, 0.30, 0.45, 0.35, 0.50, 0.40, 0.30, 0.45, 0.35]
LARGEST = [0.30] * 10


def test_a_clear_win_ships_the_model() -> None:
    better = [value + 0.10 for value in CHANGED]
    data = rows("largest-files", LARGEST) + rows("most-changed-files", CHANGED) + rows("m", better)
    shipped, decision = choose(data, "m")
    assert shipped == "m"
    assert decision["bestBaseline"] == "most-changed-files"
    assert decision["comparison"]["wins"] == 10


def test_a_better_mean_without_support_ships_the_baseline() -> None:
    noisy = [
        v + d for v, d in zip(CHANGED, [0.5, -0.2, 0.3, -0.2, 0.2, -0.2, 0.1, -0.2, 0.1, -0.2], strict=True)
    ]
    data = rows("largest-files", LARGEST) + rows("most-changed-files", CHANGED) + rows("m", noisy)
    shipped, decision = choose(data, "m")
    assert decision["comparison"]["mean"] > 0
    assert decision["comparison"]["ci95"][0] < 0
    assert shipped == "most-changed-files"


def test_a_loss_ships_the_better_baseline() -> None:
    data = rows("largest-files", CHANGED) + rows("most-changed-files", LARGEST) + rows("m", LARGEST)
    assert choose(data, "m")[0] == "largest-files"


def test_repositories_count_equally_whatever_their_number_of_cutoffs() -> None:
    data = [Row("a", t, "m", 1.0, 1, 0) for t in range(3)] + [Row("b", 0, "m", 0.0, 1, 0)]
    data += [Row("a", t, "o", 0.5, 1, 0) for t in range(3)] + [Row("b", 0, "o", 0.5, 1, 0)]
    result = paired(data, "m", "o")
    assert result["mean"] == pytest.approx(0.0)
    assert (result["wins"], result["ties"], result["losses"]) == (1, 0, 1)


def test_report_on_synthetic_repositories(make_example: ExampleFactory) -> None:
    rng = np.random.default_rng(3)
    training = [make_example(f"t{r}/n", cutoff, rng) for r in range(6) for cutoff in TRAIN_CUTOFFS]
    test = [make_example(f"u{r}/n", cutoff, rng) for r in range(10) for cutoff in TEST_CUTOFFS]
    entries = [RepoEntry(f"u{r}/n", "Python", "test", "", f"root{r}", 1, 1, 1) for r in range(10)]
    trained = {
        "contender": "logistic-regression",
        "trainingRoots": ["abc"],
        "models": {"logistic-regression": train.fit("logistic-regression", {"alpha": 1.0}, training)},
    }
    result = json.loads(json.dumps(report(trained, Manifest(entries, []), test), allow_nan=False))

    # In this synthetic world labels follow past fixes only, so the model must win.
    assert result["shipped"] == "logistic-regression"
    summary = result["test"]["summary"]
    assert summary["most-past-fixes"]["precisionAt20"] > summary["random"]["precisionAt20"] + 0.1
    assert result["test"]["pairs"] == 30
    assert sum(share for share, _, _ in result["test"]["calibration"]["logistic-regression"]["bins"]) == (
        pytest.approx(1.0)
    )
    spec = shipped_spec(result["shipped"], trained)
    assert spec["trainingRoots"] == ["abc"]
    scores = scorer_from_json(spec)(test[0].table)
    assert np.all((scores > 0) & (scores < 1))
    assert scorer_from_json(shipped_spec("largest-files", trained))(test[0].table).max() == 1.0

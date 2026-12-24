"""Choose hyper-parameters and fit: `python -m codecity.ml.train`.

Reads training repositories only. Writes data/ml/models.json: both fitted models, exported, and the
name of the contender, fixed here before the test repositories are looked at.
"""

from __future__ import annotations

import hashlib
import json
import logging
import time
from collections import defaultdict
from collections.abc import Mapping, Sequence
from concurrent.futures import Executor, ProcessPoolExecutor
from dataclasses import asdict, dataclass, replace
from itertools import product
from typing import Any

import numpy as np
import numpy.typing as npt
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression

from codecity.ml.dataset import DATA, PROCESSES, Example, RepoEntry, code_digest, load_manifest, load_split
from codecity.ml.features import FEATURES
from codecity.ml.metrics import average_precision, precision_at_k, random_precision
from codecity.ml.protocol import CV_FOLDS, CV_VALIDATION_CUTOFFS, HORIZON, HORIZON_DAYS, SEED
from codecity.ml.scoring import BASELINES, SCHEMA, Scorer, scorer_from_json

log = logging.getLogger(__name__)

MODELS = DATA / "models.json"
SHUFFLES = 20

Params = Mapping[str, float]
GRID: dict[str, list[dict[str, float]]] = {
    "logistic-regression": [{"alpha": alpha} for alpha in (0.1, 1.0, 10.0, 100.0, 1000.0)],
    "gradient-boosting": [
        {"max_leaf_nodes": leaves, "max_iter": trees, "min_samples_leaf": smallest}
        for leaves, trees, smallest in product((4, 8, 16), (50, 100, 200), (50, 200))
    ],
}
LEARNING_RATE = 0.05


@dataclass(frozen=True, slots=True)
class CvScore:
    average_precision: float
    precision_at_20: float


@dataclass(frozen=True, slots=True)
class Trial:
    family: str
    params: Params
    score: CvScore


def fit(family: str, params: Params, examples: Sequence[Example]) -> dict[str, Any]:
    """Fit one model and return it in the JSON form that ships."""
    x = np.vstack([example.table.x for example in examples])
    y = np.concatenate([example.labels for example in examples]).astype(np.int64)
    # Every (repository, cutoff) weighs the same, however many files it has; the mean weight is 1.
    weight = np.concatenate(
        [np.full(len(e.labels), len(x) / (len(examples) * len(e.labels))) for e in examples]
    )
    kind, fitted = _FITTERS[family](params, x, y, weight)
    return {
        "schema": SCHEMA,
        "id": f"{family}-v1",
        "kind": kind,
        "horizonDays": HORIZON_DAYS,
        "features": list(FEATURES),
        "params": fitted,
    }


def _fit_logistic(
    params: Params, x: npt.NDArray[Any], y: npt.NDArray[Any], weight: npt.NDArray[Any]
) -> tuple[str, dict[str, Any]]:
    center = np.average(x, axis=0, weights=weight)
    scale = np.sqrt(np.average((x - center) ** 2, axis=0, weights=weight))
    scale[scale == 0] = 1.0
    model = LogisticRegression(alpha=params["alpha"], max_iter=5_000)
    model.fit((x - center) / scale, y, sample_weight=weight)
    return "logistic", {
        "center": center.tolist(),
        "scale": scale.tolist(),
        "weights": model.coef_[0].tolist(),
        "intercept": float(model.intercept_[0]),
    }


def _fit_boosting(
    params: Params, x: npt.NDArray[Any], y: npt.NDArray[Any], weight: npt.NDArray[Any]
) -> tuple[str, dict[str, Any]]:
    model = HistGradientBoostingClassifier(
        learning_rate=LEARNING_RATE,
        max_leaf_nodes=int(params["max_leaf_nodes"]),
        max_iter=int(params["max_iter"]),
        min_samples_leaf=int(params["min_samples_leaf"]),
        early_stopping=False,
        random_state=SEED,
    )
    model.fit(x, y, sample_weight=weight)
    return "trees", export_trees(model)


_FITTERS = {"logistic-regression": _fit_logistic, "gradient-boosting": _fit_boosting}


def export_trees(model: HistGradientBoostingClassifier) -> dict[str, Any]:
    """Read the fitted trees out of scikit-learn. They are private there, so a test compares every
    exported prediction with `predict_proba`."""
    trees = []
    for (predictor,) in model._predictors:
        nodes = predictor.nodes
        leaf = nodes["is_leaf"].astype(bool)
        own = np.arange(len(nodes))
        trees.append(
            {
                "feature": np.where(leaf, 0, nodes["feature_idx"]).tolist(),
                "threshold": np.where(leaf, 0.0, nodes["num_threshold"]).tolist(),
                "left": np.where(leaf, own, nodes["left"]).tolist(),
                "right": np.where(leaf, own, nodes["right"]).tolist(),
                "value": nodes["value"].tolist(),
                "depth": int(nodes["depth"].max()),
            }
        )
    return {"base": float(np.ravel(model._baseline_prediction)[0]), "trees": trees}


def folds(repos: Sequence[RepoEntry]) -> list[set[str]]:
    """Deal the repositories into folds, spreading each language over all of them."""
    dealt = sorted(repos, key=lambda r: (r.language, hashlib.sha256(f"{SEED}:{r.name}".encode()).digest()))
    return [{r.name for r in dealt[fold::CV_FOLDS]} for fold in range(CV_FOLDS)]


def split_fold(examples: Sequence[Example], held_out: set[str]) -> tuple[list[Example], list[Example]]:
    """Fit on other repositories and earlier label windows; validate on these repositories, later."""
    first_validation = min(CV_VALIDATION_CUTOFFS)
    fitting = [e for e in examples if e.repo not in held_out and e.cutoff + HORIZON <= first_validation]
    validation = [e for e in examples if e.repo in held_out and e.cutoff in CV_VALIDATION_CUTOFFS]
    return fitting, validation


def per_repo_mean(values: Sequence[tuple[str, float]]) -> dict[str, float]:
    """Average within each repository first, so that all repositories count the same."""
    grouped: defaultdict[str, list[float]] = defaultdict(list)
    for repo, value in values:
        if not np.isnan(value):
            grouped[repo].append(value)
    return {repo: float(np.mean(group)) for repo, group in grouped.items()}


def cross_validate(
    family: str, params: Params, examples: Sequence[Example], groups: Sequence[set[str]]
) -> CvScore:
    scored: list[tuple[Example, npt.NDArray[np.float64]]] = []
    for held_out in groups:
        fitting, validation = split_fold(examples, held_out)
        scorer = scorer_from_json(fit(family, params, fitting))
        scored += [(example, scorer(example.table)) for example in validation]
    return summarise(scored)


def summarise(scored: Sequence[tuple[Example, npt.NDArray[np.float64]]]) -> CvScore:
    ap = per_repo_mean([(e.repo, average_precision(s, e.labels)) for e, s in scored])
    p20 = per_repo_mean([(e.repo, precision_at_k(s, e.labels)) for e, s in scored])
    return CvScore(float(np.mean(list(ap.values()))), float(np.mean(list(p20.values()))))


def score_all(scorer: Scorer, examples: Sequence[Example]) -> CvScore:
    return summarise([(example, scorer(example.table)) for example in examples])


def shuffled(examples: Sequence[Example], seed: int) -> list[Example]:
    """The same files with their labels dealt out at random inside each (repository, cutoff)."""
    rng = np.random.default_rng(seed)
    return [replace(example, labels=rng.permutation(example.labels)) for example in examples]


def _shuffled_run(trial: Trial, examples: Sequence[Example], groups: Sequence[set[str]], seed: int) -> float:
    return cross_validate(trial.family, trial.params, shuffled(examples, seed), groups).precision_at_20


def search(pool: Executor, examples: Sequence[Example], groups: Sequence[set[str]]) -> list[Trial]:
    """Cross-validate the whole grid."""
    grid = [(family, params) for family, options in GRID.items() for params in options]
    futures = [pool.submit(cross_validate, family, params, examples, groups) for family, params in grid]
    return [Trial(family, params, f.result()) for (family, params), f in zip(grid, futures, strict=True)]


def shuffled_control(
    pool: Executor, trial: Trial, examples: Sequence[Example], groups: Sequence[set[str]]
) -> dict[str, float]:
    futures = [pool.submit(_shuffled_run, trial, examples, groups, seed) for seed in range(SHUFFLES)]
    values = [future.result() for future in futures]
    return {"mean": float(np.mean(values)), "min": min(values), "max": max(values)}


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", datefmt="%H:%M:%S")
    started = time.perf_counter()
    manifest = load_manifest()
    examples = list(load_split(manifest, "train"))
    groups = folds(manifest.of("train"))
    with ProcessPoolExecutor(PROCESSES) as pool:
        trials = search(pool, examples, groups)
        best = {
            family: max((t for t in trials if t.family == family), key=lambda t: t.score.average_precision)
            for family in GRID
        }
        control = {family: shuffled_control(pool, trial, examples, groups) for family, trial in best.items()}
    validation = [e for e in examples if e.cutoff in CV_VALIDATION_CUTOFFS]
    chance = per_repo_mean([(e.repo, random_precision(e.labels)) for e in validation])
    base_rate = float(np.mean(list(chance.values())))
    result = {
        "codeDigest": code_digest(),
        "trainingRoots": [entry.root for entry in manifest.of("train")],
        "trainingRepos": len({e.repo for e in examples}),
        "trainingPairs": len(examples),
        "trainingRows": sum(len(e.labels) for e in examples),
        "positiveRate": float(np.mean([e.labels.mean() for e in examples])),
        "contender": max(best.values(), key=lambda t: t.score.average_precision).family,
        "crossValidation": {
            "baseRate": base_rate,
            "baselines": {name: asdict(score_all(scorer, validation)) for name, scorer in BASELINES.items()},
            "best": {family: asdict(trial) for family, trial in best.items()},
            "trials": [asdict(trial) for trial in trials],
        },
        "shuffledLabels": {"runs": SHUFFLES, "baseRate": base_rate, "precisionAt20": control},
        "models": {family: fit(family, trial.params, examples) for family, trial in best.items()},
    }
    MODELS.write_text(json.dumps(result), encoding="utf-8")
    log.info("%s", json.dumps({key: value for key, value in result.items() if key != "models"}, indent=1))
    log.info("trained in %.0f s", time.perf_counter() - started)


if __name__ == "__main__":
    main()

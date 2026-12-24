"""Ranking metrics that treat ties fairly, and intervals over repositories."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass

import numpy as np
import numpy.typing as npt

from codecity.ml.protocol import BOOTSTRAP_DRAWS, SEED, TOP_K

Vector = npt.NDArray[np.float64]


def expected_in_top(scores: npt.ArrayLike, values: npt.ArrayLike, k: int = TOP_K) -> float:
    """Sum of `values` over the k best scores, averaged over all ways to break ties at the cut.

    Commit counts tie often. Breaking ties by path or input order would hand a method an
    advantage, or a handicap, that has nothing to do with its ranking.
    """
    score = np.asarray(scores, dtype=np.float64)
    value = np.asarray(values, dtype=np.float64)
    if len(score) <= k:
        return float(value.sum())
    threshold = np.sort(score)[-k]
    above, tied = score > threshold, score == threshold
    seats = k - int(above.sum())
    return float(value[above].sum() + value[tied].sum() * seats / int(tied.sum()))


def precision_at_k(scores: npt.ArrayLike, labels: npt.ArrayLike, k: int = TOP_K) -> float:
    return expected_in_top(scores, labels, k) / k


def random_precision(labels: npt.ArrayLike, k: int = TOP_K) -> float:
    """Expected precision@k of a random order."""
    label = np.asarray(labels, dtype=np.float64)
    return float(label.sum()) * min(1.0, k / len(label)) / k if len(label) else 0.0


def ceiling(labels: npt.ArrayLike, k: int = TOP_K) -> float:
    return min(int(np.asarray(labels).sum()), k) / k


def average_precision(scores: npt.ArrayLike, labels: npt.ArrayLike) -> float:
    """Area under the precision-recall steps, one step per distinct score. NaN without positives."""
    score = np.asarray(scores, dtype=np.float64)
    label = np.asarray(labels, dtype=np.float64)
    if not label.any():
        return float("nan")
    order = np.argsort(-score, kind="stable")
    ends = np.append(np.flatnonzero(np.diff(score[order])), len(score) - 1)
    hits = np.cumsum(label[order])[ends]
    recall = hits / label.sum()
    return float(np.sum(np.diff(recall, prepend=0.0) * hits / (ends + 1)))


@dataclass(frozen=True, slots=True)
class Interval:
    mean: float
    low: float
    high: float


def bootstrap(per_repo: Mapping[str, float]) -> Interval:
    """Mean and 95 % percentile interval, resampling whole repositories."""
    values = np.array([per_repo[name] for name in sorted(per_repo)])
    rng = np.random.default_rng(SEED)
    draws = values[rng.integers(0, len(values), size=(BOOTSTRAP_DRAWS, len(values)))].mean(axis=1)
    low, high = np.percentile(draws, [2.5, 97.5])
    return Interval(float(values.mean()), float(low), float(high))


def leave_one_out_range(per_repo: Mapping[str, float]) -> tuple[float, float]:
    """Lowest and highest mean when any single repository is dropped."""
    values = np.array(list(per_repo.values()))
    means = (values.sum() - values) / (len(values) - 1)
    return float(means.min()), float(means.max())


@dataclass(frozen=True, slots=True)
class Reliability:
    brier: float
    bins: list[tuple[float, float, float]]  # weight share, mean predicted, observed rate


def reliability(groups: Sequence[tuple[Vector, Vector]], bins: int = 10) -> Reliability:
    """Calibration over (probabilities, labels) groups that all carry the same weight."""
    probability = np.concatenate([p for p, _ in groups])
    label = np.concatenate([y for _, y in groups])
    weight = np.concatenate([np.full(len(p), 1 / (len(p) * len(groups))) for p, _ in groups])
    index = np.minimum((probability * bins).astype(int), bins - 1)
    rows = []
    for b in range(bins):
        inside = index == b
        share = float(weight[inside].sum())
        if share > 0:
            predicted = float(np.average(probability[inside], weights=weight[inside]))
            rows.append((share, predicted, float(np.average(label[inside], weights=weight[inside]))))
    return Reliability(float(np.sum(weight * (probability - label) ** 2)), rows)

"""Rankers that need numpy only: exported models, and the baselines they have to beat.

The evaluation scores through this module too, so the published numbers describe the code that ships.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Protocol

import numpy as np
import numpy.typing as npt

from codecity.ml.features import FEATURES, FeatureTable, percentile_ranks

Vector = npt.NDArray[np.float64]
SCHEMA = 1


class Scorer(Protocol):
    def __call__(self, table: FeatureTable) -> Vector:
        """One score in 0..1 per row of the table; higher means more likely to be fixed soon."""
        ...


@dataclass(frozen=True, slots=True)
class ColumnRank:
    """A baseline: the file's rank within the repository by one plain number. Not a probability."""

    column: str

    def __call__(self, table: FeatureTable) -> Vector:
        ranks: Vector = percentile_ranks(table.column(self.column)[:, None])[:, 0]
        return ranks


@dataclass(frozen=True, slots=True)
class Logistic:
    center: Vector
    scale: Vector
    weights: Vector
    intercept: float

    def __call__(self, table: FeatureTable) -> Vector:
        return _sigmoid(((table.x - self.center) / self.scale) @ self.weights + self.intercept)


@dataclass(frozen=True, slots=True)
class Tree:
    feature: npt.NDArray[np.intp]
    threshold: Vector
    left: npt.NDArray[np.intp]  # a leaf points to itself
    right: npt.NDArray[np.intp]
    value: Vector
    depth: int

    def __call__(self, x: npt.NDArray[np.float64]) -> Vector:
        node = np.zeros(len(x), dtype=np.intp)
        rows = np.arange(len(x))
        for _ in range(self.depth):
            goes_left = x[rows, self.feature[node]] <= self.threshold[node]
            node = np.where(goes_left, self.left[node], self.right[node])
        leaves: Vector = self.value[node]
        return leaves


@dataclass(frozen=True, slots=True)
class BoostedTrees:
    base: float
    trees: tuple[Tree, ...]

    def __call__(self, table: FeatureTable) -> Vector:
        return _sigmoid(self.base + sum((tree(table.x) for tree in self.trees), np.zeros(len(table.x))))


BASELINES: dict[str, ColumnRank] = {
    "largest-files": ColumnRank("lines"),
    "most-changed-files": ColumnRank("commits"),
}
REFERENCES: dict[str, ColumnRank] = {"most-past-fixes": ColumnRank("fixes")}


def scorer_from_json(spec: Mapping[str, Any]) -> Scorer:
    if spec["schema"] != SCHEMA:
        raise ValueError(f"predictor schema {spec['schema']} is not supported")
    kind, params = spec["kind"], spec["params"]
    if kind == "rank":
        return ColumnRank(params["column"])
    if tuple(spec["features"]) != FEATURES:
        raise ValueError("the exported model was trained on different features")
    if kind == "logistic":
        return Logistic(
            np.array(params["center"]),
            np.array(params["scale"]),
            np.array(params["weights"]),
            params["intercept"],
        )
    if kind == "trees":
        return BoostedTrees(params["base"], tuple(_tree(tree) for tree in params["trees"]))
    raise ValueError(f"unknown predictor kind {kind!r}")


def _tree(spec: Mapping[str, Any]) -> Tree:
    return Tree(
        np.array(spec["feature"], dtype=np.intp),
        np.array(spec["threshold"], dtype=np.float64),
        np.array(spec["left"], dtype=np.intp),
        np.array(spec["right"], dtype=np.intp),
        np.array(spec["value"], dtype=np.float64),
        int(spec["depth"]),
    )


def _sigmoid(z: Vector) -> Vector:
    out: Vector = 1.0 / (1.0 + np.exp(-np.clip(z, -700, 700)))
    return out

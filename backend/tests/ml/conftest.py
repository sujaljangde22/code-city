from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
from ml_support import ExampleFactory, RepoBuilder

from codecity.ml.dataset import Example
from codecity.ml.features import FEATURES, PER_FILE, FeatureTable, percentile_ranks


@pytest.fixture
def builder(tmp_path: Path) -> RepoBuilder:
    return RepoBuilder(tmp_path / "work")


@pytest.fixture
def make_example() -> ExampleFactory:
    """Synthetic examples: labels depend on past fixes with a given strength."""

    def make(
        repo: str, cutoff: int, rng: np.random.Generator, files: int = 120, signal: float = 4.0
    ) -> Example:
        raw = rng.gamma(1.0, 20.0, size=(files, len(PER_FILE))).round()
        ranks = percentile_ranks(raw)
        drive = ranks[:, PER_FILE.index("fixes")]
        labels = rng.random(files) < 1 / (1 + np.exp(-(signal * (drive - 0.5) - 1.0)))
        x = np.hstack([ranks, np.full((files, len(FEATURES) - len(PER_FILE)), rng.normal())])
        table = FeatureTable(tuple(range(files)), tuple(f"f{i:04}.py" for i in range(files)), raw, x)
        return Example(repo, cutoff, table, labels, labels)

    return make

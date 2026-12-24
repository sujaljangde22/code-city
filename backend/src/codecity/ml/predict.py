"""The predictor the worker loads. Numpy only: no scikit-learn, no pickle."""

from __future__ import annotations

import json
from dataclasses import dataclass
from functools import cache
from importlib.resources import files

from codecity.engine.model import FileFacts, History, Prediction, Predictor
from codecity.ml.features import feature_table
from codecity.ml.scoring import Scorer, scorer_from_json
from codecity.ml.timeline import landing_times

ARTIFACT = "predictor.json"


@dataclass(frozen=True, slots=True)
class ShippedPredictor:
    model: str
    horizon_days: int
    training_roots: frozenset[str]
    scorer: Scorer

    def __call__(self, history: History, facts: list[FileFacts]) -> Prediction:
        table = feature_table(history, facts)
        scores = self.scorer(table)
        return Prediction(
            scores={file_id: float(score) for file_id, score in zip(table.file_ids, scores, strict=True)},
            meta={
                "model": self.model,
                "horizonDays": self.horizon_days,
                "cutoff": int(landing_times(history.mainline)[-1]),
                # The first commit identifies a project whatever it is called, forks included.
                "inTrainingSet": history.mainline[0].sha in self.training_roots,
            },
        )


@cache
def load_predictor() -> Predictor:
    spec = json.loads(files("codecity.ml").joinpath(ARTIFACT).read_text(encoding="utf-8"))
    return ShippedPredictor(
        model=spec["id"],
        horizon_days=spec["horizonDays"],
        training_roots=frozenset(spec["trainingRoots"]),
        scorer=scorer_from_json(spec),
    )

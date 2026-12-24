"""Open the test set: `python -m codecity.ml.evaluate`.

Scores the exported models and the baselines on the test repositories, applies the shipping rule,
and writes docs/benchmarks/ml.json and the predictor that the app loads.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass, replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
import numpy.typing as npt

from codecity.ml.dataset import ROOT, Example, Manifest, code_digest, load_manifest, load_split
from codecity.ml.metrics import (
    average_precision,
    bootstrap,
    ceiling,
    expected_in_top,
    leave_one_out_range,
    precision_at_k,
    random_precision,
    reliability,
)
from codecity.ml.predict import ARTIFACT
from codecity.ml.protocol import HORIZON_DAYS, TOP_K
from codecity.ml.scoring import BASELINES, REFERENCES, SCHEMA, Scorer, scorer_from_json
from codecity.ml.train import MODELS, per_repo_mean

log = logging.getLogger(__name__)

RESULTS = ROOT / "docs" / "benchmarks" / "ml.json"
RANDOM = "random"

Vector = npt.NDArray[np.float64]


@dataclass(frozen=True, slots=True)
class Row:
    """One method on one repository at one cutoff."""

    repo: str
    cutoff: int
    method: str
    precision: float
    average_precision: float
    share_of_lines: float  # of all candidate lines, how many are in the top 20


def score_examples(examples: Sequence[Example], scorers: Mapping[str, Scorer]) -> list[Row]:
    rows = []
    for example in examples:
        lines = example.table.column("lines")
        total = max(1.0, float(lines.sum()))
        for name, scorer in scorers.items():
            scores = scorer(example.table)
            rows.append(
                Row(
                    example.repo,
                    example.cutoff,
                    name,
                    precision_at_k(scores, example.labels),
                    average_precision(scores, example.labels),
                    expected_in_top(scores, lines) / total,
                )
            )
        rate = float(example.labels.mean())
        rows.append(
            Row(
                example.repo,
                example.cutoff,
                RANDOM,
                random_precision(example.labels),
                rate if rate > 0 else float("nan"),
                min(1.0, TOP_K / len(lines)),
            )
        )
    return rows


def by_repo(rows: Sequence[Row], method: str, field: str = "precision") -> dict[str, float]:
    return per_repo_mean([(row.repo, getattr(row, field)) for row in rows if row.method == method])


def paired(rows: Sequence[Row], method: str, other: str) -> dict[str, Any]:
    ours, theirs = by_repo(rows, method), by_repo(rows, other)
    difference = {repo: ours[repo] - theirs[repo] for repo in ours}
    values = np.array(list(difference.values()))
    interval = bootstrap(difference)
    low, high = leave_one_out_range(difference)
    return {
        "method": method,
        "against": other,
        "mean": interval.mean,
        "ci95": [interval.low, interval.high],
        "leaveOneRepoOut": [low, high],
        "wins": int(np.sum(values > 1e-9)),
        "ties": int(np.sum(np.abs(values) <= 1e-9)),
        "losses": int(np.sum(values < -1e-9)),
    }


def summarise(rows: Sequence[Row], methods: Sequence[str]) -> dict[str, dict[str, Any]]:
    summary = {}
    for method in methods:
        precision = bootstrap(by_repo(rows, method))
        ranking = bootstrap(by_repo(rows, method, "average_precision"))
        summary[method] = {
            "precisionAt20": precision.mean,
            "precisionAt20Ci95": [precision.low, precision.high],
            "averagePrecision": ranking.mean,
            "averagePrecisionCi95": [ranking.low, ranking.high],
            "shareOfLinesInTop20": float(np.mean(list(by_repo(rows, method, "share_of_lines").values()))),
        }
    return summary


def choose(rows: Sequence[Row], contender: str) -> tuple[str, dict[str, Any]]:
    """The shipping rule of docs/ML_PROTOCOL.md."""
    baseline = max(BASELINES, key=lambda name: float(np.mean(list(by_repo(rows, name).values()))))
    comparison = paired(rows, contender, baseline)
    wins = comparison["mean"] > 0 and comparison["ci95"][0] > 0
    return (contender if wins else baseline), {"bestBaseline": baseline, "comparison": comparison}


def _per_repo(
    manifest: Manifest, examples: Sequence[Example], rows: Sequence[Row], methods: Sequence[str]
) -> list[dict[str, Any]]:
    languages = {entry.name: entry.language for entry in manifest.repos}
    out = []
    for repo in dict.fromkeys(example.repo for example in examples):
        own = [example for example in examples if example.repo == repo]
        out.append(
            {
                "repo": repo,
                "language": languages[repo],
                "cutoffs": [
                    {
                        "cutoff": datetime.fromtimestamp(example.cutoff, UTC).date().isoformat(),
                        "candidates": len(example.labels),
                        "positives": int(example.labels.sum()),
                        "ceiling": ceiling(example.labels),
                        "precisionAt20": {
                            row.method: row.precision
                            for row in rows
                            if (row.repo, row.cutoff) == (repo, example.cutoff)
                        },
                    }
                    for example in own
                ],
                "precisionAt20": {method: by_repo(rows, method)[repo] for method in methods},
                "ceiling": float(np.mean([ceiling(example.labels) for example in own])),
            }
        )
    return out


def _by_language(per_repo: Sequence[Mapping[str, Any]], methods: Sequence[str]) -> dict[str, Any]:
    languages = dict.fromkeys(entry["language"] for entry in per_repo)
    groups = {name: [entry for entry in per_repo if entry["language"] == name] for name in languages}
    return {
        language: {
            "repos": len(group),
            **{method: float(np.mean([e["precisionAt20"][method] for e in group])) for method in methods},
        }
        for language, group in groups.items()
    }


def _share_of_ceiling(
    examples: Sequence[Example], rows: Sequence[Row], methods: Sequence[str]
) -> dict[str, float]:
    top = {(example.repo, example.cutoff): ceiling(example.labels) for example in examples}
    out = {}
    for method in methods:
        shares = [
            (row.repo, row.precision / top[row.repo, row.cutoff])
            for row in rows
            if row.method == method and top[row.repo, row.cutoff] > 0
        ]
        out[method] = float(np.mean(list(per_repo_mean(shares).values())))
    return out


def _mean_precision(examples: Sequence[Example], scorers: Mapping[str, Scorer]) -> dict[str, float]:
    rows = score_examples(examples, scorers)
    return {name: float(np.mean(list(by_repo(rows, name).values()))) for name in [*scorers, RANDOM]}


def _calibration(examples: Sequence[Example], scorer: Scorer) -> dict[str, Any]:
    result = reliability([(scorer(e.table), e.labels.astype(np.float64)) for e in examples])
    constant = reliability(
        [(np.full(len(e.labels), e.labels.mean()), e.labels.astype(np.float64)) for e in examples]
    )
    return {"brier": result.brier, "brierOfTrueBaseRate": constant.brier, "bins": result.bins}


def shipped_spec(name: str, trained: Mapping[str, Any]) -> dict[str, Any]:
    if name in BASELINES:
        spec: dict[str, Any] = {
            "schema": SCHEMA,
            "id": name,
            "kind": "rank",
            "horizonDays": HORIZON_DAYS,
            "params": {"column": BASELINES[name].column},
            "trainingRoots": [],
        }
        return spec
    return {**trained["models"][name], "trainingRoots": trained["trainingRoots"]}


def report(
    trained: Mapping[str, Any],
    manifest: Manifest,
    test: Sequence[Example],
    preloaded: Sequence[Example] = (),
) -> dict[str, Any]:
    """Everything the evaluation publishes, from exported models and labelled examples."""
    models = {family: scorer_from_json(spec) for family, spec in trained["models"].items()}
    scorers: dict[str, Scorer] = {**BASELINES, **REFERENCES, **models}
    methods = [*scorers, RANDOM]
    rows = score_examples(test, scorers)
    shipped, decision = choose(rows, trained["contender"])
    per_repo = _per_repo(manifest, test, rows, methods)
    return {
        "horizonDays": HORIZON_DAYS,
        "shipped": shipped,
        "contender": trained["contender"],
        "decision": decision,
        "test": {
            "repos": len(per_repo),
            "pairs": len(test),
            "candidates": sum(len(e.labels) for e in test),
            "pairsWithFewerThan20Positives": sum(int(e.labels.sum()) < TOP_K for e in test),
            "pairsWithoutPositives": sum(not e.labels.any() for e in test),
            "meanCeiling": float(np.mean([entry["ceiling"] for entry in per_repo])),
            "summary": summarise(rows, methods),
            "paired": [
                paired(rows, method, other)
                for method in models
                for other in [*BASELINES, *REFERENCES, RANDOM, *models]
                if other != method
            ],
            "byLanguage": _by_language(per_repo, methods),
            "perRepo": per_repo,
            "calibration": {family: _calibration(test, model) for family, model in models.items()},
        },
        "secondary": {
            "shareOfCeiling": _share_of_ceiling(test, rows, methods),
            "fixesOfAnySize": _mean_precision([replace(e, labels=e.labels_any_size) for e in test], scorers),
            "preloaded": _preloaded(preloaded, scorers),
        },
        "training": {key: value for key, value in trained.items() if key not in {"models", "trainingRoots"}},
        "repositories": asdict(manifest),
    }


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    digest = code_digest()
    trained = json.loads(MODELS.read_text(encoding="utf-8"))
    if trained["codeDigest"] != digest:
        raise SystemExit("the models come from other feature code: run codecity.ml.dataset and .train again")
    manifest = load_manifest()
    result = {
        "protocol": "docs/ML_PROTOCOL.md",
        "evaluatedAt": datetime.now(UTC).isoformat(timespec="seconds"),
        "codeDigest": digest,
        **report(
            trained, manifest, list(load_split(manifest, "test")), list(load_split(manifest, "preloaded"))
        ),
    }
    RESULTS.parent.mkdir(parents=True, exist_ok=True)
    RESULTS.write_text(json.dumps(result, indent=1) + "\n", encoding="utf-8")
    spec = shipped_spec(result["shipped"], trained)
    Path(__file__).with_name(ARTIFACT).write_text(json.dumps(spec) + "\n", encoding="utf-8")
    log.info("%s", json.dumps({key: result[key] for key in ("shipped", "contender", "decision")}, indent=1))


def _preloaded(examples: Sequence[Example], scorers: Mapping[str, Scorer]) -> dict[str, Any]:
    rows = score_examples(examples, scorers)
    return {
        repo: {
            "ceiling": float(np.mean([ceiling(e.labels) for e in examples if e.repo == repo])),
            **{method: by_repo(rows, method)[repo] for method in (*scorers, RANDOM)},
        }
        for repo in dict.fromkeys(e.repo for e in examples)
    }


if __name__ == "__main__":
    main()

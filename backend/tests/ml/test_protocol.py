"""The guarantees of docs/ML_PROTOCOL.md that can be checked on constants and committed files."""

import json
from importlib.resources import files
from itertools import pairwise

import pytest

from codecity.ml.dataset import MANIFEST, load_manifest
from codecity.ml.protocol import HORIZON, TEST_CUTOFFS, TRAIN_CUTOFFS
from codecity.ml.repos import LANGUAGES, POOL, PRELOADED, QUOTAS, draw_order


def owner(name: str) -> str:
    return name.split("/")[0].lower()


def test_label_windows_never_overlap() -> None:
    assert max(TRAIN_CUTOFFS) + HORIZON < min(TEST_CUTOFFS)
    for earlier, later in pairwise((*TRAIN_CUTOFFS, *TEST_CUTOFFS)):
        assert earlier + HORIZON < later


def test_pool_has_one_repository_per_organisation_and_no_preloaded_city() -> None:
    names = [name for language in LANGUAGES for name in POOL[language]]
    owners = [owner(name) for name in names]
    assert len(names) == 55
    assert len(set(owners)) == len(owners)
    assert not set(owners) & {owner(name) for name in PRELOADED}


def test_quotas() -> None:
    assert sum(q["test"] for q in QUOTAS.values()) == 10
    assert sum(q["train"] for q in QUOTAS.values()) == 20


manifest_exists = pytest.mark.skipif(not MANIFEST.exists(), reason="the dataset has not been drawn yet")


@manifest_exists
def test_manifest_follows_the_draw() -> None:
    manifest = load_manifest()
    rejected = {entry.name for entry in manifest.rejected}
    for language in LANGUAGES:
        test = [e.name for e in manifest.of("test") if e.language == language]
        train = [e.name for e in manifest.of("train") if e.language == language]
        eligible = [name for name in draw_order(language) if name not in rejected]
        assert test + train == eligible[: len(test) + len(train)]
        assert len(test) == QUOTAS[language]["test"]


@manifest_exists
def test_no_project_is_in_two_splits() -> None:
    manifest = load_manifest()
    roots = [entry.root for entry in manifest.repos]
    assert len(set(roots)) == len(roots), "two repositories share their first commit: one is a fork"


@manifest_exists
def test_shipped_model_names_its_training_repositories() -> None:
    spec = json.loads(files("codecity.ml").joinpath("predictor.json").read_text())
    trained_on = {entry.root for entry in load_manifest().of("train")}
    assert set(spec["trainingRoots"]) == (set() if spec["kind"] == "rank" else trained_on)

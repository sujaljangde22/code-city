from itertools import pairwise, permutations

import numpy as np
import pytest
from hypothesis import given
from hypothesis import strategies as st
from sklearn.metrics import average_precision_score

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

rows = st.lists(st.tuples(st.integers(0, 4), st.booleans()), min_size=1, max_size=7)


@given(rows, st.integers(1, 5))
def test_ties_count_at_their_expected_value(pairs: list[tuple[int, bool]], k: int) -> None:
    scores = [s for s, _ in pairs]
    labels = [y for _, y in pairs]
    # Every way to order the files that respects the scores, i.e. every tie-break.
    orders = [
        order
        for order in permutations(range(len(pairs)))
        if all(scores[a] >= scores[b] for a, b in pairwise(order))
    ]
    brute = np.mean([sum(labels[i] for i in order[:k]) for order in orders])
    assert expected_in_top(scores, labels, k) == pytest.approx(brute)


@given(rows)
def test_average_precision_matches_scikit_learn(pairs: list[tuple[int, bool]]) -> None:
    scores = [s for s, _ in pairs]
    labels = [y for _, y in pairs]
    if any(labels):
        assert average_precision(scores, labels) == pytest.approx(average_precision_score(labels, scores))
    else:
        assert np.isnan(average_precision(scores, labels))


def test_constant_scores_are_no_better_than_random() -> None:
    labels = np.arange(100) < 30
    assert precision_at_k(np.zeros(100), labels) == pytest.approx(0.30)
    assert random_precision(labels) == pytest.approx(0.30)


def test_few_positives_lower_the_ceiling_not_the_denominator() -> None:
    labels = np.arange(100) < 5
    assert ceiling(labels) == 0.25
    assert precision_at_k(-np.arange(100), labels) == 0.25


def test_bootstrap_is_reproducible_and_brackets_the_mean() -> None:
    per_repo = {f"r{i}": value for i, value in enumerate([0.1, 0.2, 0.0, 0.3, -0.1])}
    first, second = bootstrap(per_repo), bootstrap(dict(reversed(per_repo.items())))
    assert first == second
    assert first.low < first.mean < first.high
    assert first.mean == pytest.approx(0.1)
    assert leave_one_out_range(per_repo) == pytest.approx((0.05, 0.15))


def test_reliability_weighs_groups_equally() -> None:
    big = (np.full(900, 0.05), np.zeros(900))
    small = (np.full(10, 0.95), np.ones(10))
    result = reliability([big, small])
    assert [round(share, 6) for share, _, _ in result.bins] == [0.5, 0.5]
    assert result.brier == pytest.approx(0.05**2)

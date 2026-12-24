"""Files that change together.

Every non-merge commit that touches 2 to `max_files` files counts once for each pair of them; larger
commits (reformatting, mass renames) say nothing about a relation and are ignored. That cap also
bounds the work per commit. Strength is the Jaccard index: commits touching both files, divided by
commits touching either. Commits that touch only one file count in the denominator, because they are
evidence that the files change independently.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Container, Iterable
from itertools import combinations
from typing import NamedTuple

from codecity.engine.model import Commit


class Pair(NamedTuple):
    a: int
    b: int
    together: int
    strength: float


def coupled_pairs(
    commits: Iterable[Commit],
    files: Container[int],
    *,
    max_files: int,
    min_together: int,
    min_strength: float,
) -> list[Pair]:
    """Pairs among `files` above both thresholds, by file ids with a < b."""
    touched: Counter[int] = Counter()
    together: Counter[tuple[int, int]] = Counter()
    for commit in commits:
        if len(commit.changes) > max_files:
            continue
        ids = sorted(change.file_id for change in commit.changes if change.file_id in files)
        touched.update(ids)
        together.update(combinations(ids, 2))
    pairs = []
    for (a, b), count in together.items():
        if count >= min_together:
            strength = count / (touched[a] + touched[b] - count)
            if strength >= min_strength:
                pairs.append(Pair(a, b, count, strength))
    pairs.sort()
    return pairs

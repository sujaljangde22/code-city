import numpy as np
import pytest

from codecity.engine.model import Commit, FileChange, FileFacts, FileIdentity, History, Lang
from codecity.ml.features import FEATURES, PER_FILE, candidates, feature_table, percentile_ranks

DAY = 86_400


def facts(file_id: int, path: str, loc: int, lang: Lang = Lang.PYTHON, is_test: bool = False) -> FileFacts:
    return FileFacts(file_id, path, lang, is_test, loc * 10, loc, loc // 2, 1, 0, 0, 0)


def edit(file_id: int, lines: int = 1) -> FileChange:
    return FileChange(file_id, "M", f"f{file_id}", None, "0" * 40, lines, 0)


def commit(index: int, day: int, changes: list[FileChange], author: int = 0, fix: bool = False) -> Commit:
    return Commit(f"{index:040}", day * DAY, author, "s", fix, index, False, changes)


@pytest.fixture
def past() -> History:
    commits = [
        commit(0, 0, [edit(0, 10), edit(1, 20)]),
        commit(1, 100, [edit(0, 5)], author=1, fix=True),
        commit(2, 480, [edit(1, 7)], author=1, fix=True),
        commit(3, 490, [edit(1, 2)], author=1),
        commit(4, 500, [edit(2, 3)]),
    ]
    files = [FileIdentity(0, [(0, "b.py")]), FileIdentity(1, [(0, "a.py")]), FileIdentity(2, [(4, "c.py")])]
    return History("4", "main", commits, commits, files, ["Ada", "Bob"])


def test_plain_values(past: History) -> None:
    table = feature_table(past, [facts(0, "b.py", 40), facts(1, "a.py", 9), facts(2, "c.py", 3)])
    assert table.paths == ("a.py", "b.py", "c.py")
    assert table.file_ids == (1, 0, 2)
    assert table.column("commits").tolist() == [3, 2, 1]
    assert table.column("commits_30d").tolist() == [2, 0, 1]
    assert table.column("commits_365d").tolist() == [2, 0, 1]
    assert table.column("churn").tolist() == [29, 15, 3]
    assert table.column("churn_365d").tolist() == [9, 0, 3]
    assert table.column("fixes").tolist() == [1, 1, 0]
    assert table.column("fixes_365d").tolist() == [1, 0, 0]
    assert table.column("fixes_recency") == pytest.approx([0.5 ** (20 / 180), 0.5 ** (400 / 180), 0])
    assert table.column("authors").tolist() == [2, 2, 1]
    assert table.column("age_days").tolist() == [500, 500, 0]
    assert table.column("idle_days").tolist() == [10, 400, 0]


def test_the_model_sees_ranks_and_the_recent_fix_share(past: History) -> None:
    table = feature_table(past, [facts(0, "b.py", 40), facts(1, "a.py", 9), facts(2, "c.py", 3)])
    assert table.x.shape == (3, len(FEATURES))
    assert table.x[:, PER_FILE.index("lines")].tolist() == [0.5, 1.0, 0.0]
    share = 1 / 3  # only a.py was fixed in the last 180 days
    assert table.x[:, -1] == pytest.approx(np.log((share + 0.01) / (1.01 - share)))


def test_candidates_are_parsed_source_files_that_are_not_tests() -> None:
    kept = candidates(
        [
            facts(0, "z.ts", 1, Lang.TYPESCRIPT),
            facts(1, "a.py", 1),
            facts(2, "tests/a.py", 1, is_test=True),
            facts(3, "README.md", 1, Lang.DOCS),
        ]
    )
    assert [f.path for f in kept] == ["a.py", "z.ts"]


def test_no_candidates(past: History) -> None:
    table = feature_table(past, [])
    assert table.x.shape == (0, len(FEATURES))


def test_percentile_ranks_share_ties_and_ignore_scale() -> None:
    values = np.array([[5.0], [1.0], [5.0], [9.0]])
    assert percentile_ranks(values)[:, 0].tolist() == [0.5, 0.0, 0.5, 1.0]
    assert np.array_equal(percentile_ranks(values), percentile_ranks(values**3))
    assert percentile_ranks(values[:1]).tolist() == [[0.5]]

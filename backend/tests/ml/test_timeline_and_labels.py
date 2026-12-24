from collections.abc import Sequence

from codecity.engine.model import Commit, FileChange, FileIdentity, History
from codecity.ml.labels import fixed_files, is_focused_fix, tree_at
from codecity.ml.timeline import lagging_share, landed_by, landing_times

DAY = 86_400


def change(file_id: int, path: str, status: str = "M", old: str | None = None, lines: int = 1) -> FileChange:
    return FileChange(file_id, status, path, old, "0" * 40, lines, 0)  # type: ignore[arg-type]


def commit(index: int, time: int, changes: Sequence[FileChange] = (), fix: bool = False) -> Commit:
    return Commit(f"{index:040}", time, 0, "subject", fix, index, False, list(changes))


def history(commits: list[Commit]) -> History:
    ids = {c.file_id for m in commits for c in m.changes}
    files = [FileIdentity(i, [(0, f"f{i}")]) for i in sorted(ids)]
    return History(commits[-1].sha, "main", commits, commits, files, ["Ada"])


def test_a_rebased_date_does_not_make_a_commit_visible_early() -> None:
    mainline = [commit(0, 100), commit(1, 500), commit(2, 200), commit(3, 600)]
    landing = landing_times(mainline)
    assert landing.tolist() == [100, 500, 500, 600]
    assert landed_by(landing, 300) == 1  # commit 2 says 200, but its parent is from 500
    assert landed_by(landing, 500) == 3
    assert landed_by(landing, 99) == 0


def test_lagging_share_finds_clocks_that_cannot_be_trusted() -> None:
    mainline = [commit(0, 100 * DAY), commit(1, 10 * DAY), commit(2, 95 * DAY), commit(3, 101 * DAY)]
    assert lagging_share(mainline, 30 * DAY) == 0.25


def test_only_focused_fixes_that_change_lines_count() -> None:
    log = [
        commit(0, 0, [change(i, f"f{i}", "A") for i in range(5)]),
        commit(1, 1, [change(0, "f0")], fix=True),
        commit(2, 2, [change(1, "f1")]),
        commit(3, 3, [change(2, "g2", "R", "f2", lines=0)], fix=True),
        commit(4, 4, [change(3, "f3", "D")], fix=True),
        commit(5, 5, [change(4, "f4"), *(change(100 + i, f"x{i}") for i in range(30))], fix=True),
    ]
    past = history(log)
    assert fixed_files(past, 0, 6) == {0}
    assert 4 in fixed_files(past, 0, 6, max_files=None)
    assert fixed_files(past, 2, 6) == set()
    assert not is_focused_fix(log[5])


def test_tree_follows_chains_and_swaps() -> None:
    log = [
        commit(0, 0, [change(0, "a", "A"), change(1, "b", "A"), change(2, "c", "A")]),
        commit(1, 1, [change(0, "b", "R", "a"), change(1, "d", "R", "b")]),
        commit(2, 2, [change(0, "d", "R", "b"), change(1, "b", "R", "d")]),
        commit(3, 3, [change(2, "c", "D"), change(3, "c", "A")]),
    ]
    past = history(log)
    assert tree_at(past, 2) == {"b": 0, "d": 1, "c": 2}
    assert tree_at(past, 3) == {"d": 0, "b": 1, "c": 2}
    assert tree_at(past, 4) == {"d": 0, "b": 1, "c": 3}

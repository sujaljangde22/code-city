from __future__ import annotations

import random
from pathlib import Path
from typing import Literal

import pytest
from gitbuilder import RepoBuilder, Tree, git, lines

from codecity.engine.git import GitRepo, TreeChange
from codecity.engine.history import read_history
from codecity.engine.identity import FileTracker
from codecity.engine.model import AnalysisError, Commit, History

GRACE = "Grace Example <grace@example.com>"


def ls_tree(repo: GitRepo, sha: str) -> dict[str, str]:
    """Regular files as git itself lists them."""
    listing = git(repo.git_dir, "ls-tree", "-r", "-z", sha).split("\0")[:-1]
    entries = (line.split("\t", 1) for line in listing)
    return {path: info.split()[2] for info, path in entries if info.startswith("100")}


def replay(history: History) -> list[dict[int, tuple[str, str]]]:
    """file id -> (path, blob) after every mainline commit, using nothing but the changes."""
    state: dict[int, tuple[str, str]] = {}
    states = []
    for commit in history.mainline:
        for change in commit.changes:
            if change.status == "D":
                del state[change.file_id]
            else:
                assert change.blob is not None
                state[change.file_id] = (change.path, change.blob)
        states.append(dict(state))
    return states


def check_against_git(repo: GitRepo, history: History) -> None:
    for commit, state in zip(history.mainline, replay(history), strict=True):
        assert dict(state.values()) == ls_tree(repo, commit.sha)
    for commit in [*history.mainline, *history.commits]:
        ids = [change.file_id for change in commit.changes]
        assert len(ids) == len(set(ids))
    for file in history.files:
        at = [index for index, _ in file.paths]
        assert at == sorted(at)
    expected = git(repo.git_dir, "rev-list", "--no-merges", history.head).split()
    assert sorted(c.sha for c in history.commits) == sorted(expected)
    assert [c.mainline_index for c in history.commits] == sorted(c.mainline_index for c in history.commits)


def by_subject(history: History) -> dict[str, Commit]:
    return {commit.subject: commit for commit in history.commits}


def test_rename_keeps_identity_and_revival_restores_it(builder: RepoBuilder) -> None:
    builder.commit({"a.py": lines(20), "gone.py": lines(8, "other")})
    builder.commit(moves={"a.py": "pkg/b.py"})
    builder.commit({"gone.py": None})
    builder.commit({"gone.py": lines(9, "back")})
    builder.commit({"a.py": "a new file under the old name\n"})
    repo = builder.build()
    history = read_history(repo)
    check_against_git(repo, history)
    assert [file.paths for file in history.files] == [
        [(0, "a.py"), (1, "pkg/b.py")],
        [(0, "gone.py")],
        [(4, "a.py")],
    ]


def test_swaps_chains_and_rename_onto_a_deleted_path(builder: RepoBuilder) -> None:
    a, b, c = lines(20, "a"), lines(20, "b"), lines(20, "c")
    builder.commit({"a": a, "b": b, "c": c})
    builder.commit(moves={"a": "b", "b": "a"})
    builder.commit(moves={"a": "b", "b": "d"})
    builder.commit({"c": None})
    builder.commit(moves={"d": "c"})
    builder.commit({"c": None})
    builder.commit({"c": a})
    repo = builder.build()
    history = read_history(repo)
    check_against_git(repo, history)
    # git reports a swap as two modifications, so identity stays with the path.
    assert history.files[0].paths == [(0, "a")]
    # Reviving a path brings back the file that was deleted there last.
    assert history.mainline[-1].changes[0].file_id == history.mainline[-2].changes[0].file_id


def test_modes_types_symlinks_and_submodules(builder: RepoBuilder) -> None:
    text = lines(5).encode()
    builder.commit({"run.sh": text, "link": ("120000", b"run.sh"), "sub": ("160000", b"1" * 40), "t": text})
    builder.commit({"run.sh": ("100755", text)})
    builder.commit({"t": ("120000", b"run.sh")})
    builder.commit({"t": ("100644", text), "link": ("100644", b"now a file\n")})
    builder.commit(moves={"sub": "moved"})
    repo = builder.build()
    history = read_history(repo)
    check_against_git(repo, history)
    assert {file.path for file in history.files} == {"run.sh", "t", "link"}
    chmod = history.mainline[1].changes[0]
    assert (chmod.status, chmod.added, chmod.deleted) == ("M", 0, 0)
    assert [c.status for m in history.mainline for c in m.changes if c.path == "t"] == ["A", "D", "A"]


def test_awkward_paths(builder: RepoBuilder) -> None:
    names = [
        "tab\there",
        'quo"te',
        "back\\slash",
        "new\nline",
        "日本/naïve.py",
        "bad\udcff.txt",
        ":colon",
        " x ",
    ]
    builder.commit({name: lines(4, name.encode("utf-8", "replace").hex()) for name in names})
    builder.commit(moves={name: f"dir/{name}" for name in names})
    repo = builder.build()
    history = read_history(repo)
    check_against_git(repo, history)
    assert {file.path for file in history.files} == {f"dir/{name}" for name in names}
    assert len(history.files) == len(names)


def test_side_branch_work_is_credited_to_its_author(builder: RepoBuilder) -> None:
    base = builder.commit({"a.py": lines(30), "z.py": lines(3)})
    main = builder.commit({"z.py": lines(4)})
    side = builder.commit({"a.py": lines(31)}, parents=[base], message="Fix crash on start", author=GRACE)
    builder.commit({"a.py": lines(31)}, parents=[main, side], message="Merge branch 'fix-crash'")
    repo = builder.build()
    history = read_history(repo)
    check_against_git(repo, history)
    fix = by_subject(history)["Fix crash on start"]
    assert (history.authors[fix.author], fix.is_fix, fix.mainline_index) == ("Grace Example", True, 2)
    assert [(c.file_id, c.added) for c in fix.changes] == [(0, 1)]
    merge = history.mainline[-1]
    assert (merge.is_merge, merge.is_fix) == (True, False)
    assert merge.sha not in {c.sha for c in history.commits}


def test_rename_on_a_branch_keeps_identity_across_the_merge(builder: RepoBuilder) -> None:
    base = builder.commit({"old.py": lines(40), "z": "z\n"})
    main = builder.commit({"z": "zz\n"})
    edit = builder.commit({"old.py": lines(41)}, parents=[base], message="edit before")
    move = builder.commit(moves={"old.py": "new.py"}, parents=[edit], message="move")
    rewrite = builder.commit({"new.py": lines(40, "rewritten")}, parents=[move], message="rewrite")
    new = ("100644", lines(40, "rewritten").encode())
    builder.commit({"old.py": None, "new.py": new}, parents=[main, rewrite], message="Merge branch 'x'")
    repo = builder.build()
    history = read_history(repo)
    check_against_git(repo, history)
    # Compared directly, old.py and new.py share nothing; only the branch's own rename links them.
    assert history.files[0].paths == [(0, "old.py"), (2, "new.py")]
    commits = by_subject(history)
    for subject in ("edit before", "move", "rewrite"):
        assert [c.file_id for c in commits[subject].changes] == [0]


def test_branch_that_still_uses_the_old_name(builder: RepoBuilder) -> None:
    base = builder.commit({"old.py": lines(40), "z": "z\n"})
    renamed = builder.commit(moves={"old.py": "new.py"}, message="rename on main")
    unrelated = builder.commit({"z": "zz\n"})
    side = builder.commit({"old.py": lines(42)}, parents=[base], message="late edit")
    builder.commit({"new.py": lines(42)}, parents=[unrelated, side], message="Merge branch 'late'")
    assert renamed == 1
    repo = builder.build()
    history = read_history(repo)
    check_against_git(repo, history)
    assert [c.file_id for c in by_subject(history)["late edit"].changes] == [0]


def test_names_used_only_on_a_branch(builder: RepoBuilder) -> None:
    base = builder.commit({"util.py": lines(30, "u"), "z": "z\n"})
    main = builder.commit({"z": "zz\n"})
    draft = builder.commit({"draft.py": lines(30)}, parents=[base], message="add draft")
    named = builder.commit(moves={"draft.py": "final.py"}, parents=[draft], message="name it")
    edited = builder.commit({"util.py": lines(31, "u")}, parents=[named], message="edit util")
    deleted = builder.commit({"util.py": None}, parents=[edited], message="drop util")
    reused = builder.commit({"util.py": lines(30, "new")}, parents=[deleted], message="unrelated util")
    moved = builder.commit(moves={"util.py": "tools.py"}, parents=[reused], message="move it")
    tip = builder.trees[moved]
    # The merge keeps the main line's util.py, so that is one file throughout and tools.py another.
    files = {"final.py": tip["final.py"], "tools.py": tip["tools.py"]}
    builder.commit(files, parents=[main, moved], message="Merge branch 'n'")
    repo = builder.build()
    history = read_history(repo)
    check_against_git(repo, history)
    paths = {
        subject: [history.files[change.file_id].path for change in commit.changes]
        for subject, commit in by_subject(history).items()
    }
    assert paths["add draft"] == paths["name it"] == ["final.py"]
    assert paths["edit util"] == paths["drop util"] == paths["unrelated util"] == ["util.py"]
    assert paths["move it"] == ["tools.py"]


def test_splitting_a_file_on_a_branch(builder: RepoBuilder) -> None:
    base = builder.commit({"app.py": lines(40), "z": "z\n"})
    main = builder.commit({"z": "zz\n"})
    edit = builder.commit({"app.py": lines(41)}, parents=[base], message="edit app")
    move = builder.commit(moves={"app.py": "core/app.py"}, parents=[edit], message="move app")
    back = builder.commit({"app.py": "from core.app import *\n"}, parents=[move], message="put app back")
    tip = builder.trees[back]
    files = {"app.py": tip["app.py"], "core/app.py": tip["core/app.py"]}
    builder.commit(files, parents=[main, back], message="Merge branch 'split'")
    repo = builder.build()
    history = read_history(repo)
    check_against_git(repo, history)
    commits = by_subject(history)
    credited = {
        subject: [history.files[change.file_id].path for change in commits[subject].changes]
        for subject in ("edit app", "move app", "put app back")
    }
    assert credited == {"edit app": ["app.py"], "move app": ["core/app.py"], "put app back": ["app.py"]}


def test_a_commit_lists_a_file_once_even_if_git_missed_the_rename(builder: RepoBuilder) -> None:
    base = builder.commit({"old.py": lines(40), "z": "z\n"})
    main = builder.commit({"z": "zz\n"})
    lossy = builder.commit({"old.py": None, "new.py": lines(7, "stub")}, parents=[base], message="lossy")
    side = builder.commit({"new.py": lines(40)}, parents=[lossy])
    new = ("100644", lines(40).encode())
    builder.commit({"old.py": None, "new.py": new}, parents=[main, side], message="Merge branch 'n'")
    repo = builder.build()
    history = read_history(repo)
    check_against_git(repo, history)
    (change,) = by_subject(history)["lossy"].changes
    assert (change.file_id, change.status, change.old_path, change.path) == (0, "R", "old.py", "new.py")
    assert (change.added, change.deleted) == (7, 40)


def test_paths_that_never_reach_the_main_line_are_dropped(builder: RepoBuilder) -> None:
    base = builder.commit({"a": lines(5)})
    main = builder.commit({"a": lines(6)})
    draft = builder.commit({"draft": lines(9, "d"), "kept": lines(9, "k")}, parents=[base], message="draft")
    final = builder.commit({"draft": None}, parents=[draft], message="tidy")
    kept = ("100644", lines(9, "k").encode())
    builder.commit({"kept": kept}, parents=[main, final], message="Merge branch 'd'")
    repo = builder.build()
    history = read_history(repo)
    check_against_git(repo, history)
    assert [c.path for c in by_subject(history)["draft"].changes] == ["kept"]
    assert by_subject(history)["tidy"].changes == []


def test_octopus_merges_and_unrelated_roots(builder: RepoBuilder) -> None:
    base = builder.commit({"a": lines(5)})
    one = builder.commit({"one": lines(5, "1")}, parents=[base])
    two = builder.commit({"two": lines(5, "2")}, parents=[base])
    root = builder.commit({"lib/x": lines(5, "x")}, parents=[], message="unrelated root")
    all_files = {p: t[p] for t in (builder.trees[n] for n in (one, two, root)) for p in t}
    builder.commit(dict(all_files), parents=[base, one, two, root], message="Merge branches 'a', 'b' and 'c'")
    repo = builder.build()
    history = read_history(repo)
    check_against_git(repo, history)
    assert len(history.mainline) == 2
    assert {c.mainline_index for c in history.commits} == {0, 1}
    assert [c.path for c in by_subject(history)["unrelated root"].changes] == ["lib/x"]


def test_nothing_after_the_revision_is_visible(builder: RepoBuilder, tmp_path: Path) -> None:
    old = "Ada <ada@old.example.com>"
    builder.commit({"a.py": lines(20), "b.py": lines(20, "b")}, author=old)
    cut = builder.commit({"a.py": lines(21)}, author=old, message="Fix crash")
    builder.commit(moves={"a.py": "c.py"})
    builder.commit({".mailmap": "Future Name <ada@old.example.com>\n", ".gitattributes": "*.py binary\n"})
    builder.commit({"b.py": None}, author="Ada Newname <ada@old.example.com>")
    full = builder.build()

    alone = RepoBuilder(tmp_path / "alone.git", builder.trees[: cut + 1], builder._stream[:])
    cutoff = b"commit refs/import/2\n"
    stream = b"".join(alone._stream)
    alone._stream = [stream[: stream.index(cutoff)]]
    truncated = alone.build()

    assert alone.shas[cut] == builder.shas[cut]
    assert read_history(full, builder.shas[cut]) == read_history(truncated)
    assert "Future Name" in read_history(full).authors


def test_authors_are_merged_by_email_and_never_shown_as_one(builder: RepoBuilder) -> None:
    for author in (
        "ada <ADA@example.com>",
        "Ada Example <ada@example.com>",
        "Ada Example <ada@example.com>",
        "ada@home.example.com <ada@home.example.com>",
        "Bob bob@example.com <bob@example.com>",
        " <nobody@example.com>",
    ):
        builder.commit({"f": lines(len(builder.trees) + 1)}, author=author)
    history = read_history(builder.build())
    names = [history.authors[c.author] for c in history.commits]
    assert names[:3] == ["Ada Example"] * 3
    assert names[4] == "Bob"
    assert names[3].startswith("Unnamed author") and names[5].startswith("Unnamed author")
    assert not any("@" in name for name in history.authors)


def test_repository_settings_cannot_change_the_result(builder: RepoBuilder, tmp_path: Path) -> None:
    builder.commit({"a.py": lines(3), ".gitattributes": "*.py binary diff=evil\n"})
    builder.commit({"a.py": lines(5)})
    repo = builder.build()
    proof = tmp_path / "executed"
    for key, value in {
        "attr.tree": "HEAD",
        "diff.evil.command": f"touch {proof}",
        "diff.evil.textconv": f"touch {proof}",
        "diff.external": f"touch {proof}",
        "core.fsmonitor": f"touch {proof}",
        "diff.renames": "false",
    }.items():
        git(repo.git_dir, "config", key, value)
    change = read_history(repo).commits[1].changes[0]
    assert (change.added, change.binary) == (2, False)
    assert not proof.exists()


def test_errors_have_stable_codes(builder: RepoBuilder) -> None:
    repo = builder.build()
    with pytest.raises(AnalysisError) as empty:
        read_history(repo)
    assert empty.value.code == "empty_repo"


def test_commit_limit(builder: RepoBuilder) -> None:
    for i in range(4):
        builder.commit({"f": lines(i)})
    repo = builder.build()
    assert len(read_history(repo, max_commits=4).commits) == 4
    with pytest.raises(AnalysisError) as error:
        read_history(repo, max_commits=3)
    assert error.value.code == "too_many_commits"


def test_empty_commits_and_hostile_dates(builder: RepoBuilder) -> None:
    builder.commit({"f": "x\n"})
    builder.commit(message=b"\xff\xfe not utf-8")
    builder.commit(message="")
    builder._stream = [part.replace(b"1600086400 +0000", b"99999999999 +0000") for part in builder._stream]
    history = read_history(builder.build())
    assert [len(c.changes) for c in history.commits] == [1, 0, 0]
    assert all(0 <= c.time < 2**32 for c in history.commits)


PATHS = [f"{folder}{name}" for folder in ("", "d/", "e/f/") for name in ("a", "b", "c", "x.py", "y.py")]


def random_edits(rng: random.Random, tree: Tree) -> Tree:
    """Adds, edits, deletes, type changes and moves, some of them too different for git to pair."""
    tree = dict(tree)
    for _ in range(rng.choice([0, 1, 1, 2, 3])):
        path = rng.choice(PATHS if len(tree) < 5 else list(tree))
        action = rng.choice(["write", "append", "delete", "link", "move", "move", "move", "swap"])
        if action == "write" or path not in tree:
            tree[path] = ("100644", lines(rng.randint(1, 30), f"tag{rng.randint(0, 9)}").encode())
        elif action == "append" and tree[path][0] == "100644":
            tree[path] = ("100644", tree[path][1] + b"tail\n" * rng.randint(1, 9))
        elif action == "delete":
            del tree[path]
        elif action == "link":
            tree[path] = ("120000", b"target")
        elif action == "move":
            mode, content = tree.pop(path)
            free = [p for p in PATHS if p not in tree and p != path]
            extra = b"moved\n" * (rng.randint(0, 9) if mode == "100644" else 0)
            tree[rng.choice(free or PATHS)] = (mode, content + extra)
        elif action == "swap" and (other := rng.choice(list(tree))) != path:
            tree[path], tree[other] = tree[other], tree[path]
    return tree


def random_repository(rng: random.Random, builder: RepoBuilder, commits: int) -> None:
    tips = [builder.commit({"a": lines(20), "b": lines(20, "b"), "d/a": lines(20, "d")})]
    for _ in range(commits):
        at = 0 if rng.random() < 0.5 else rng.randrange(len(tips))
        parents = [tips[at]]
        action = rng.choices(["commit", "branch", "merge", "root"], [10, 4, 5, 1])[0]
        if action == "root":
            parents = []
        elif action == "merge":
            parents += [
                tip for tip in rng.sample(tips, min(len(tips), rng.choice([1, 2, 3]))) if tip != tips[at]
            ]
        before = builder.trees[parents[0]] if parents else {}
        tree = dict(before)
        for other in parents[1:]:
            theirs = builder.trees[other]
            tree = {p: v for p, v in tree.items() if p in theirs or rng.random() < 0.6}
            tree |= {p: v for p, v in theirs.items() if rng.random() < 0.6}
        if action != "merge" or rng.random() < 0.2:
            tree = random_edits(rng, tree)
        tip = builder.commit({p: None for p in before if p not in tree} | tree, parents=parents)
        if action in ("commit", "merge"):
            tips[at] = tip
        else:
            tips.append(tip)
    builder.commit(parents=[tips[0]], message="tip")


@pytest.mark.parametrize("seed", range(12))
def test_replayed_history_always_matches_git(seed: int, builder: RepoBuilder) -> None:
    random_repository(random.Random(seed), builder, commits=120)
    repo = builder.build()
    history = read_history(repo)
    check_against_git(repo, history)
    # Guard against a generator that stops producing the interesting cases.
    assert sum(c.is_merge for c in history.mainline) >= 5
    assert sum(change.status == "R" for c in history.commits for change in c.changes) >= 5
    middle = builder.shas[60]
    check_against_git(repo, read_history(repo, middle))


def test_tracker_applies_a_commit_as_one_step() -> None:
    def change(status: Literal["A", "M", "D", "R"], path: str, old: str | None = None) -> TreeChange:
        return TreeChange(status, path, old, "0" * 40, 1, 1, False)

    tracker = FileTracker()
    tracker.advance(0, [change("A", "a"), change("A", "b"), change("A", "c")])
    tracker.advance(1, [change("R", "b", "a"), change("R", "a", "b")])
    assert tracker.live == {"a": 1, "b": 0, "c": 2}
    tracker.advance(2, [change("R", "b", "a"), change("R", "c", "b"), change("D", "c")])
    assert tracker.live == {"b": 1, "c": 0}


def test_a_path_that_a_branch_used_for_two_files(builder: RepoBuilder) -> None:
    base = builder.commit({"a.py": lines(40), "z": "z\n"})
    main = builder.commit({"z": "zz\n"})
    scratch = builder.commit({"tmp.py": "scratch\n"}, parents=[base], message="add scratch")
    cleared = builder.commit({"tmp.py": None}, parents=[scratch], message="drop scratch")
    first = builder.commit(moves={"a.py": "tmp.py"}, parents=[cleared], message="first move")
    last = builder.commit(moves={"tmp.py": "b.py"}, parents=[first], message="second move")
    builder.commit({"b.py": lines(40), "a.py": None}, parents=[main, last], message="Merge branch 'move'")
    repo = builder.build()
    history = read_history(repo)
    check_against_git(repo, history)
    commits = by_subject(history)
    credited = {
        subject: [history.files[change.file_id].path for change in commits[subject].changes]
        for subject in ("add scratch", "drop scratch", "first move", "second move")
    }
    # The scratch file never reached the main line, and it is not the file that later had its name.
    assert credited == {
        "add scratch": [],
        "drop scratch": [],
        "first move": ["b.py"],
        "second move": ["b.py"],
    }

from __future__ import annotations

import itertools
import random
import re
from collections import Counter
from pathlib import Path

import pytest
from gitbuilder import RepoBuilder, git, lines
from test_history import GRACE, random_repository

from codecity.engine import blobs
from codecity.engine.analyze import analyze
from codecity.engine.blobs import ParseCache
from codecity.engine.cli import describe, main
from codecity.engine.facts import file_facts
from codecity.engine.format import Container, read
from codecity.engine.git import GitRepo
from codecity.engine.history import read_history
from codecity.engine.model import (
    NONE,
    AnalysisError,
    AnalyzeOptions,
    ChunkEvent,
    Event,
    FileFacts,
    FileFlag,
    History,
    Prediction,
    ProgressEvent,
)
from codecity.engine.parse import BlobFacts
from codecity.engine.timeline import choose_snapshots

FIXED = AnalyzeOptions(parse_workers=1)


def run(repo: GitRepo, options: AnalyzeOptions = FIXED, **more: object) -> bytes:
    return analyze(
        repo.git_dir,
        owner="o",
        name="n",
        options=options,
        clock=lambda: 1_700_000_000.0,
        **more,  # type: ignore[arg-type]
    )


def rows(city: Container, tag: str, row: int, *columns: str) -> list[tuple[int, ...]]:
    start, end = city[tag]["offsets"][row : row + 2]
    return list(zip(*(city[tag][column][start:end].tolist() for column in columns), strict=True))


def paths_of(city: Container) -> list[str]:
    folders: list[str] = []
    for parent, name in zip(city["DIRS"]["parent"], city["DIRS"]["name"], strict=True):
        folders.append(("" if parent == NONE else folders[parent]) + city.strings[name] + "/")
    pairs = zip(city["FILE"]["dir"], city["FILE"]["name"], strict=True)
    return [(folders[folder] + city.strings[name]).lstrip("/") for folder, name in pairs]


def project(builder: RepoBuilder) -> GitRepo:
    """A small project with imports, hidden coupling, a rename, a deletion, a revival and binaries."""
    builder.commit(
        {
            "app/__init__.py": "",
            "app/main.py": "from app import util\n" + lines(20, "x = 1 #"),
            "app/util.py": lines(9, "y = 1 #"),
            "app/hidden.py": lines(9, "z = 1 #"),
            "app/page.html": lines(9),
            "docs/guide.md": lines(12),
            "logo.png": b"\0\1\2",
            "package-lock.json": "{}\n",
        }
    )
    function = "def f(a):\n  return a or 1\n"
    for i in range(6):
        fix = i % 2 == 0
        builder.commit(
            {
                "app/main.py": "from app import util\n" + lines(20 + i, "x = 1 #") + function * i,
                "app/util.py": lines(10 + i, "y = 1 #"),
                "app/hidden.py": lines(10 + i, "z = 1 #"),
                "app/page.html": lines(10 + i),
            },
            message="Fix crash" if fix else "Extend",
            author=GRACE if fix else "Ada Example <ada@example.com>",
        )
    builder.commit(moves={"docs/guide.md": "docs/manual.md"})
    builder.commit({"app/util.py": None})
    builder.commit({"app/util.py": "y = 2\n", "app/main.py": "print()\n"})
    return builder.build()


def test_contents(builder: RepoBuilder) -> None:
    city = read(run(project(builder)))
    paths = paths_of(city)
    row = {path: index for index, path in enumerate(paths)}
    assert paths == [
        "app/__init__.py", "app/hidden.py", "app/main.py", "app/page.html", "app/util.py", "docs/manual.md",
    ]  # fmt: skip
    counts = city.meta["counts"]
    assert counts == {
        "commits": 10, "mainline": 10, "files": 6, "authors": 2,
        "excludedBinary": 1, "excludedGenerated": 1, "excludedByLimit": 0,
    }  # fmt: skip
    assert city.meta["repo"]["branch"] == "main"

    assert rows(city, "TIME", row["app/util.py"], "snap", "loc")[-3:] == [(6, 15), (8, NONE), (9, 1)]
    main_rows = rows(city, "TIME", row["app/main.py"], "snap", "loc", "complexity", "functions")
    assert main_rows[0] == (0, 21, 1, 0)
    assert main_rows[2] == (3, 1 + 22 + 4, 1 + 2 * 2, 2)
    assert rows(city, "HEAT", row["app/hidden.py"], "snap", "churn", "commits", "fixes") == [
        (0, 9, 1, 0), (1, 1, 1, 1), (2, 1, 1, 0), (3, 1, 1, 1), (4, 1, 1, 0), (5, 1, 1, 1), (6, 1, 1, 0),
    ]  # fmt: skip
    who = rows(city, "AUTH", row["app/hidden.py"], "author", "commits")
    assert [(city.strings[a], n) for a, n in who] == [("Ada Example", 4), ("Grace Example", 3)]
    assert city["AUTH"]["distinct"][row["app/hidden.py"]] == 2

    renamed = rows(city, "PATH", row["docs/manual.md"], "snap", "path")
    assert [(at, city.strings[path]) for at, path in renamed] == [(0, "docs/guide.md"), (7, "docs/manual.md")]
    assert city["PATH"]["offsets"][-1] == 2

    imports = list(zip(*(city["IMPT"][c].tolist() for c in ("src", "dst", "from", "to")), strict=True))
    assert (row["app/main.py"], row["app/util.py"], 0, 7) in imports
    # While util.py is gone, the same statement reaches the package instead.
    assert (row["app/main.py"], row["app/__init__.py"], 8, 8) in imports

    flags = city["FILE"]["flags"].tolist()
    assert flags[row["app/main.py"]] == FileFlag.ALIVE | FileFlag.PARSED
    assert flags[row["app/page.html"]] == FileFlag.ALIVE


def test_coupling_is_imported_hidden_or_unknown(builder: RepoBuilder) -> None:
    city = read(run(project(builder)))
    paths = paths_of(city)
    kinds = {
        (paths[a].removeprefix("app/"), paths[b].removeprefix("app/")): kind
        for a, b, kind in zip(*(city["COUP"][c].tolist() for c in ("a", "b", "kind")), strict=True)
    }
    assert kinds == {
        ("main.py", "util.py"): 0,
        ("hidden.py", "main.py"): 1,
        ("hidden.py", "util.py"): 1,
        ("hidden.py", "page.html"): 2,
        ("main.py", "page.html"): 2,
        ("page.html", "util.py"): 2,
    }
    assert min(city["COUP"]["together"]) >= 5
    strength = {
        (paths[a], paths[b]): round(s / 65535, 3)
        for a, b, s in zip(*(city["COUP"][c].tolist() for c in ("a", "b", "strength")), strict=True)
    }
    # hidden.py changed in 7 commits and util.py in the same 7, plus its deletion and its return.
    assert strength["app/hidden.py", "app/util.py"] == round(7 / 9, 3)


def test_chunks_use_the_indices_of_the_full_city(builder: RepoBuilder) -> None:
    random_repository(random.Random(5), builder, commits=80)
    events: list[Event] = []
    full = read(run(builder.build(), on_event=events.append))
    chunks = [event for event in events if isinstance(event, ChunkEvent)]
    assert chunks[0].kind == "skeleton"
    skeleton = read(chunks[0].data)
    assert skeleton.partial and not full.partial
    assert paths_of(skeleton) == paths_of(full)
    for tag in ("SNAP", "DIST"):
        assert all((skeleton[tag][c] == full[tag][c]).all() for c in full[tag])
    assert (skeleton["FILE"]["maxBytes"] == full["FILE"]["maxBytes"]).all()

    assert sorted(c.district for c in chunks[1:] if c.district is not None) == list(
        range(len(full["DIST"]["dir"]))
    )
    for chunk in chunks[1:]:
        part = read(chunk.data)
        assert part.meta["district"] == chunk.district
        first = part.meta["firstFile"]
        assert first == full["DIST"]["firstFile"][chunk.district]
        assert len(part["TIME"]["offsets"]) - 1 == full["DIST"]["fileCount"][chunk.district]
        for r in range(len(part["TIME"]["offsets"]) - 1):
            columns = ("snap", "loc", "complexity", "functions")
            assert rows(part, "TIME", r, *columns) == rows(full, "TIME", first + r, *columns)

    fractions = [event.fraction for event in events if isinstance(event, ProgressEvent)]
    assert fractions == sorted(fractions)
    assert (fractions[0], fractions[-1]) == (0.0, 1.0)


@pytest.mark.parametrize("seed", range(4))
def test_every_snapshot_matches_git(seed: int, builder: RepoBuilder) -> None:
    random_repository(random.Random(100 + seed), builder, commits=60)
    repo = builder.build()
    history = read_history(repo)
    city = read(run(repo, AnalyzeOptions(parse_workers=1, max_snapshots=9)))
    names = paths_of(city)
    shas = [bytes(sha).hex() for sha in city["SNAP"]["sha"].reshape(-1, 20)]
    assert len(shas) == min(9, len(history.mainline))
    assert (shas[0], shas[-1]) == (history.mainline[0].sha, history.head)

    for at, sha in enumerate(shas):
        shown = {}
        for row, final in enumerate(names):
            loc = [n for s, n in rows(city, "TIME", row, "snap", "loc") if s <= at]
            path = [city.strings[p] for s, p in rows(city, "PATH", row, "snap", "path") if s <= at]
            if loc and loc[-1] != NONE:
                shown[path[-1] if path else final] = loc[-1]
        listing = git(repo.git_dir, "ls-tree", "-r", sha).splitlines()
        expected = {}
        for line in listing:
            mode, _, rest = line.partition(" ")
            if mode.startswith("100"):
                blob, path = rest.split(" ")[1].split("\t")
                expected[path] = len(git(repo.git_dir, "cat-file", "blob", blob).splitlines())
        assert shown == expected

    # Nothing is lost when commits are spread over snapshots.
    text = {f.file_id for f in file_facts(repo, history, options=FIXED)}
    per_file: Counter[int] = Counter()
    churn: Counter[int] = Counter()
    for commit in history.commits:
        for change in commit.changes:
            per_file[change.file_id] += 1
            churn[change.file_id] += change.added + change.deleted
    row_of = {path: row for row, path in enumerate(names) if city["FILE"]["flags"][row] & FileFlag.ALIVE}
    for file in history.files:
        if file.id in text:
            cells = rows(city, "HEAT", row_of[file.path], "churn", "commits")
            assert (sum(c for c, _ in cells), sum(n for _, n in cells)) == (churn[file.id], per_file[file.id])


def test_line_counts_agree_with_the_sum_of_diffs(builder: RepoBuilder) -> None:
    random_repository(random.Random(7), builder, commits=100)
    repo = builder.build()
    history = read_history(repo)
    balance: Counter[int] = Counter()
    for commit in history.mainline:
        for change in commit.changes:
            balance[change.file_id] += change.added - change.deleted
    facts = file_facts(repo, history, options=FIXED)
    assert facts
    assert {f.file_id: f.loc for f in facts} == {f.file_id: balance[f.file_id] for f in facts}


def test_each_blob_is_parsed_once(builder: RepoBuilder, monkeypatch: pytest.MonkeyPatch) -> None:
    parsed: Counter[bytes] = Counter()
    original = blobs.parse

    def counting(data: bytes, loc: int, kind: blobs.Kind) -> blobs.BlobFacts:
        parsed[data] += 1
        return original(data, loc, kind)

    monkeypatch.setattr(blobs, "parse", counting)
    text = lines(50)
    builder.commit({"a/x.py": text, "b/y.py": text})
    builder.commit({"a/x.py": "changed = 1\n"})
    builder.commit({"a/x.py": text, "c/z.py": "changed = 1\n"})
    repo = builder.build()
    run(repo)
    assert set(parsed.values()) == {1}
    assert len(parsed) == 2

    parsed.clear()
    cache = ParseCache()
    for sha in builder.shas:
        file_facts(repo, read_history(repo, sha), cache=cache)
    assert set(parsed.values()) == {1}


def test_no_email_is_written(builder: RepoBuilder) -> None:
    chunks: list[Event] = []
    data = run(project(builder), on_event=chunks.append)
    builder.trees.clear()
    everything = data + b"".join(c.data for c in chunks if isinstance(c, ChunkEvent))
    assert b"Grace Example" in everything
    assert not re.search(rb"[\w.+-]+@[\w-]+\.\w+", everything)


def test_output_is_deterministic_and_independent_of_workers(
    builder: RepoBuilder, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo = project(builder)
    one = run(repo)
    assert one == run(repo)
    monkeypatch.setattr(blobs, "_INLINE_BYTES", 0)
    monkeypatch.setattr(blobs, "_BATCH_BLOBS", 3)
    assert one == run(repo, AnalyzeOptions(parse_workers=2))


def test_limits(builder: RepoBuilder) -> None:
    builder.commit({f"f{i}.txt": lines(i + 1) for i in range(5)} | {"big.py": "def f(): pass\n" * 100})
    repo = builder.build()
    city = read(run(repo, AnalyzeOptions(max_files=2, max_blob_bytes=500, parse_workers=1)))
    assert paths_of(city) == ["big.py", "f4.txt"]
    assert city.meta["counts"]["excludedByLimit"] == 4
    assert any("2 largest of 6" in text for text in city.meta["warnings"])
    assert any("not parsed" in text for text in city.meta["warnings"])
    assert rows(city, "TIME", 0, "loc", "functions") == [(100, 0)]
    assert not city["FILE"]["flags"][0] & FileFlag.PARSED


def test_counts_beyond_u32_saturate(builder: RepoBuilder, monkeypatch: pytest.MonkeyPatch) -> None:
    """A few MB of pack can hold a file of billions of empty lines, rewritten in every commit."""
    builder.commit({"a.txt": "x\n"})
    builder.commit({"a.txt": "y\n"})
    repo = builder.build()
    history = read_history(repo)
    for commit in history.commits:
        commit.changes[0].added = 2**33
    monkeypatch.setattr("codecity.engine.analyze.read_history", lambda *_, **__: history)
    monkeypatch.setattr("codecity.engine.blobs.parse", lambda *_: BlobFacts(2**33))
    city = read(run(repo))
    assert rows(city, "HEAT", 0, "churn") == [(NONE,), (NONE,)]
    assert rows(city, "TIME", 0, "loc") == [(NONE - 1,)]  # NONE itself would mean "deleted"


def test_the_branch_name_is_cleaned_like_every_other_text(builder: RepoBuilder) -> None:
    builder.commit({"a.txt": "x\n"})
    repo = builder.build()
    git(repo.git_dir, "branch", "-m", "main", "m\u202eain")
    assert read(run(repo)).meta["repo"]["branch"] == "m\ufffdain"


def test_repository_without_text(builder: RepoBuilder) -> None:
    builder.commit({"logo.png": b"\0"})
    with pytest.raises(AnalysisError) as error:
        run(builder.build())
    assert error.value.code == "empty_repo"


def test_two_files_can_share_a_final_path(builder: RepoBuilder) -> None:
    builder.commit({"a.txt": lines(20), "b.txt": lines(20, "other")})
    builder.commit({"b.txt": None})
    builder.commit(moves={"a.txt": "b.txt"})
    city = read(run(builder.build()))
    assert paths_of(city) == ["b.txt", "b.txt"]
    alive = [bool(flags & FileFlag.ALIVE) for flags in city["FILE"]["flags"]]
    assert sorted(alive) == [False, True]


def test_predictor_gets_facts_and_its_scores_are_written(builder: RepoBuilder) -> None:
    seen: list[FileFacts] = []

    def predictor(history: History, facts: list[FileFacts]) -> Prediction:
        seen.extend(facts)
        return Prediction({facts[0].file_id: 0.5}, {"model": "test"})

    repo = project(builder)
    city = read(run(repo, predictor=predictor))
    assert seen == file_facts(repo, read_history(repo), options=FIXED)
    assert city.meta["prediction"] == {"model": "test"}
    scores = dict(zip(paths_of(city), city["PRED"]["score"].tolist(), strict=True))
    assert scores[seen[0].path] == 0.5
    assert sum(score != score for score in scores.values()) == len(scores) - 1
    main_file = next(f for f in seen if f.path == "app/main.py")
    assert (main_file.fan_out, main_file.fan_in, main_file.coupled) == (0, 0, 3)


@pytest.mark.parametrize("commits", [1, 2, 119, 120, 121, 34_244])
def test_choose_snapshots(commits: int) -> None:
    chosen = choose_snapshots(commits, 120)
    assert len(chosen) == min(commits, 120)
    assert (chosen[0], chosen[-1]) == (0, commits - 1)
    gaps = {b - a for a, b in itertools.pairwise(chosen)}
    assert not gaps or max(gaps) - min(gaps) <= 1


def test_command_line(builder: RepoBuilder, tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    repo, out = project(builder), tmp_path / "out" / "city.bin"
    arguments = ["analyze", str(repo.git_dir), "--owner", "o", "--name", "n", "-o", str(out)]
    assert main(arguments) == 0
    assert "100%" in capsys.readouterr().err
    assert main(["inspect", str(out)]) == 0
    summary = capsys.readouterr().out
    assert summary.strip() == describe(read(out.read_bytes())).strip()
    assert "app/hidden.py  <->  app/main.py" in summary
    assert main(["inspect", str(repo.git_dir / "HEAD")]) == 1
    assert main(["analyze", str(tmp_path / "missing"), *arguments[2:]]) == 1

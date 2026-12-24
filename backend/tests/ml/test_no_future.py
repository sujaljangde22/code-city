"""Nothing that happens after the cutoff may change a feature."""

from __future__ import annotations

import shutil
from pathlib import Path

import numpy as np
import pytest
from ml_support import RepoBuilder

from codecity.engine.facts import file_facts
from codecity.engine.git import GitRepo
from codecity.engine.history import read_history
from codecity.ml.dataset import build_example, visible_history
from codecity.ml.features import FeatureTable, feature_table
from codecity.ml.protocol import DAY, HORIZON

START = 1_600_000_000
CUTOFF = START + 400 * DAY


def source(name: str, functions: int, imports: str = "") -> str:
    body = "\n".join(
        f"def {name}_{i}(x):\n    if x:\n        return {i}\n    return x\n" for i in range(functions)
    )
    return f"{imports}\n{body}"


def write_past(repo: RepoBuilder) -> None:
    for name in ("core", "util", "io", "old"):
        repo.write(f"src/{name}.py", source(name, 3))
    repo.write("tests/test_core.py", source("test", 2, "import src.core"))
    repo.write("README.md", "hello\n")
    repo.commit("Start", START)
    for step in range(6):
        repo.write("src/core.py", source("core", 4 + step, "from src import util"))
        repo.write("src/util.py", source("util", 4 + step))
        repo.commit(
            f"Fix crash {step}" if step % 2 else f"Grow {step}", START + (20 + 60 * step) * DAY, "Bob"
        )
    repo.git("checkout", "--quiet", "-b", "topic")
    repo.write("src/io.py", source("io", 7))
    repo.commit("Fix wrong result in io", START + 380 * DAY, "Cleo")
    repo.git("checkout", "--quiet", "main")
    repo.git("merge", "--quiet", "--no-ff", "-m", "Merge topic", "topic", time=START + 390 * DAY)


def write_future(repo: RepoBuilder) -> None:
    """Everything that could leak: renames, deletions, growth, new imports, merged identities, and
    commits whose dates lie before the cutoff."""
    repo.git("mv", "src/core.py", "src/engine.py")
    repo.commit("Move core", CUTOFF + 5 * DAY)
    repo.write("src/engine.py", source("core", 40, "from src import util, io"))
    repo.commit("Fix crash after the move", CUTOFF + 10 * DAY, "Dan")
    repo.write("src/util.py", source("util", 30))
    repo.commit("Fix a rebased bug", START + 100 * DAY, "Dan")  # lands late, dated early
    repo.git("rm", "--quiet", "src/old.py")
    repo.write(".mailmap", "Ada <ada@example.invalid> <bob@example.invalid>\n")
    repo.write(".gitattributes", "*.py binary\n*.py linguist-vendored\n")
    repo.commit("Remove old", CUTOFF + 20 * DAY)
    repo.write("src/io.py", source("io", 9))
    repo.commit("Fix io, too late to count", CUTOFF + HORIZON + DAY)


def table_bytes(table: FeatureTable) -> bytes:
    return repr((table.file_ids, table.paths)).encode() + table.raw.tobytes() + table.x.tobytes()


@pytest.fixture
def repositories(builder: RepoBuilder, tmp_path: Path) -> tuple[GitRepo, GitRepo]:
    write_past(builder)
    shutil.copytree(builder.git_dir, tmp_path / "before.git")
    write_future(builder)
    return GitRepo(tmp_path / "before.git"), GitRepo(builder.git_dir)


def test_features_are_byte_identical_with_and_without_a_future(repositories: tuple[GitRepo, GitRepo]) -> None:
    before, after = repositories
    then = read_history(before)
    alone = feature_table(then, file_facts(before, then))
    full = read_history(after)
    assert len(full.mainline) > len(then.mainline)

    seen = visible_history(after, full, CUTOFF)
    assert seen is not None
    assert seen.head == then.head
    assert table_bytes(feature_table(seen, file_facts(after, seen))) == table_bytes(alone)
    example = build_example("x/y", after, full, CUTOFF)
    assert example is not None
    assert table_bytes(example.table) == table_bytes(alone)


def test_the_comparison_can_fail(repositories: tuple[GitRepo, GitRepo]) -> None:
    before, after = repositories
    then, now = read_history(before), read_history(after)
    assert table_bytes(feature_table(now, file_facts(after, now))) != table_bytes(
        feature_table(then, file_facts(before, then))
    )


def test_labels_follow_renames_and_the_window(repositories: tuple[GitRepo, GitRepo]) -> None:
    _, after = repositories
    example = build_example("x/y", after, read_history(after), CUTOFF)
    assert example is not None
    labels = dict(zip(example.table.paths, example.labels.tolist(), strict=True))
    assert labels == {
        "src/core.py": True,  # fixed under its later name
        "src/io.py": False,  # fixed a day after the window closed
        "src/old.py": False,
        "src/util.py": True,  # the commit is dated before the cutoff but landed after it
    }


def test_nothing_is_visible_before_the_first_commit(repositories: tuple[GitRepo, GitRepo]) -> None:
    _, after = repositories
    assert visible_history(after, read_history(after), START - 1) is None


def test_raw_values_at_the_cutoff(repositories: tuple[GitRepo, GitRepo]) -> None:
    _, after = repositories
    example = build_example("x/y", after, read_history(after), CUTOFF)
    assert example is not None
    fixes = dict(zip(example.table.paths, example.table.column("fixes").tolist(), strict=True))
    assert fixes == {"src/core.py": 3, "src/io.py": 1, "src/old.py": 0, "src/util.py": 3}
    assert np.all(example.table.column("idle_days") >= 0)

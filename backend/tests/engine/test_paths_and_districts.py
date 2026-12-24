from __future__ import annotations

import time

import pytest
from hypothesis import given
from hypothesis import strategies as st

from codecity.engine.classify import is_generated, is_test, language
from codecity.engine.districts import folder_tree, plan_districts
from codecity.engine.model import Lang


@pytest.mark.parametrize(
    ("path", "lang"),
    [
        ("a/b.py", Lang.PYTHON),
        ("types.pyi", Lang.PYTHON),
        ("x.mjs", Lang.JAVASCRIPT),
        ("x.d.ts", Lang.TYPESCRIPT),
        ("App.JSX", Lang.JSX),
        ("App.tsx", Lang.TSX),
        ("Makefile", Lang.SHELL),
        ("README", Lang.DOCS),
        ("App.vue", Lang.HTML),
        ("tsconfig.json", Lang.CONFIG),
        (".py", Lang.OTHER),
        ("noextension", Lang.OTHER),
    ],
)
def test_language(path: str, lang: Lang) -> None:
    assert language(path) is lang


@pytest.mark.parametrize(
    ("path", "expected"),
    [
        ("tests/helpers.py", True),
        ("pkg/test_app.py", True),
        ("pkg/app_test.go", True),
        ("src/__tests__/a.ts", True),
        ("src/button.spec.tsx", True),
        ("src/latest.py", False),
        ("src/contest.py", False),
        ("src/testimony/page.py", False),
    ],
)
def test_is_test(path: str, expected: bool) -> None:
    assert is_test(path) is expected


@pytest.mark.parametrize(
    ("path", "expected"),
    [
        ("web/package-lock.json", True),
        ("Cargo.lock", True),
        ("static/jquery.min.js", True),
        ("a/node_modules/b/index.js", True),
        ("lib/vendor/x.py", True),
        ("packages/vue/dist/vue.js", True),
        ("api/service_pb2.py", True),
        ("t/__snapshots__/a.snap", True),
        ("ext/logo.ai", True),
        ("package.json", False),
        ("src/vendor.py", False),
        ("src/minimum.js", False),
        ("distribution/setup.py", False),
        ("admin.js", False),
    ],
)
def test_is_generated(path: str, expected: bool) -> None:
    assert is_generated(path) is expected


def test_large_folders_are_split_and_tiny_ones_merged() -> None:
    paths = ["README", "setup.py", "docs/a.md", "docs/b.md"]
    paths += [f"src/core/f{i}.py" for i in range(120)]
    paths += [f"src/api/f{i}.py" for i in range(80)]
    paths += ["src/main.py", "src/one/only.py"]
    districts = {"/".join(d.folder): len(d.paths) for d in plan_districts(paths)}
    assert districts == {"": 2, "docs": 2, "src": 2, "src/api": 80, "src/core": 120}


def test_thousands_of_small_top_level_folders_do_not_become_thousands_of_districts() -> None:
    """Each district is a chunk that a browser fetches on its own."""
    paths = [f"kata{i}/solution.py" for i in range(5_000)] + [f"lib/f{i}.py" for i in range(100)]
    districts = {"/".join(d.folder): len(d.paths) for d in plan_districts(paths)}
    assert districts == {"": 5_000, "lib": 100}
    few = [f"kata{i}/solution.py" for i in range(100)]
    assert len(plan_districts(few)) == 100  # as long as they are few, all of them stand on their own


def test_deep_folders_do_not_take_quadratic_time_per_file() -> None:
    folder = "/".join(["d"] * 2_000)
    paths = [f"{folder}/f{i}.py" for i in range(2_000)]
    started = time.process_time()
    assert [len(d.paths) for d in plan_districts(paths)] == [2_000]
    assert len(folder_tree(paths)) == 2_001
    assert time.process_time() - started < 2


NAMES = st.sampled_from(["a", "b", "c", "lib", "é"])
PATHS = st.lists(st.lists(NAMES, min_size=1, max_size=5).map("/".join), max_size=60)


@given(PATHS)
def test_districts_partition_the_files(paths: list[str]) -> None:
    districts = plan_districts(paths)
    assert sorted(path for d in districts for path in d.paths) == sorted(paths)
    assert plan_districts(reversed(paths)) == districts
    assert len({d.folder for d in districts}) == len(districts)
    tree = folder_tree(paths)
    assert tree[0] == ()
    for district in districts:
        assert district.paths == sorted(district.paths, key=lambda p: p.split("/"))
        assert all(tuple(p.split("/"))[: len(district.folder)] == district.folder for p in district.paths)
        assert district.folder in tree
    assert all(folder[:-1] in tree[:row] for row, folder in enumerate(tree) if folder)

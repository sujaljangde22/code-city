from __future__ import annotations

import itertools
import json

import pytest
from hypothesis import given
from hypothesis import strategies as st

from codecity.engine.blobs import ParseCache
from codecity.engine.imports import Span, mask_ranges, resolve_imports
from codecity.engine.parse import kind_of, parse


def edges(files: dict[str, str], masks: dict[str, int] | None = None) -> dict[tuple[str, str], int]:
    paths = list(files)
    cache = ParseCache()
    spans = []
    for number, (path, text) in enumerate(files.items()):
        cache.add((path, kind_of(path)), parse(text.encode(), 1, kind_of(path)))
        spans.append(Span(number, path, path, (masks or {}).get(path, 1)))
    return {(paths[a], paths[b]): mask for (a, b), mask in resolve_imports(spans, cache).items()}


def targets(files: dict[str, str], source: str) -> set[str]:
    return {target for origin, target in edges(files) if origin == source}


def test_python_src_layout_and_submodules() -> None:
    files = {
        "src/pkg/__init__.py": "from .app import App",
        "src/pkg/app.py": "from . import helpers\nfrom .sub import deep, NAME\nimport json, os.path",
        "src/pkg/helpers.py": "import pkg.sub.deep",
        "src/pkg/json.py": "",
        "src/pkg/sub/__init__.py": "from ..helpers import x\nfrom ... import too_far",
        "src/pkg/sub/deep.py": "",
        "tests/test_app.py": "from pkg import App, helpers\nfrom util import y",
        "tests/util.py": "",
    }
    assert targets(files, "src/pkg/__init__.py") == {"src/pkg/app.py"}
    # `deep` is a submodule, NAME is not, so the import reaches the package itself as well.
    assert targets(files, "src/pkg/app.py") == {
        "src/pkg/helpers.py", "src/pkg/sub/deep.py", "src/pkg/sub/__init__.py",
    }  # fmt: skip
    assert targets(files, "src/pkg/helpers.py") == {"src/pkg/sub/deep.py"}
    assert targets(files, "src/pkg/sub/__init__.py") == {"src/pkg/helpers.py"}
    assert targets(files, "tests/test_app.py") == {
        "src/pkg/__init__.py", "src/pkg/helpers.py", "tests/util.py",
    }  # fmt: skip


def test_python_prefers_the_nearest_root_and_never_shadows_the_standard_library() -> None:
    files = {
        "examples/one/app.py": "import helper\nimport random",
        "examples/one/helper.py": "",
        "examples/two/app.py": "import helper",
        "examples/two/helper.py": "",
        "tools/random.py": "",
        "lib/thing.py": "",
        "run.py": "import thing\nimport unknown_package",
    }
    assert targets(files, "examples/one/app.py") == {"examples/one/helper.py"}
    assert targets(files, "examples/two/app.py") == {"examples/two/helper.py"}
    assert targets(files, "run.py") == {"lib/thing.py"}


def test_script_paths() -> None:
    files = {
        "src/main.ts": "import './a.js'; import './dir'; import y from '../lib/z'; import './a.css?raw'",
        "src/a.ts": "import '../../outside'; import 'react'",
        "src/dir/index.tsx": "import '..'",
        "src/index.ts": "",
        "lib/z.js": "module.exports = require('./z.json')",
        "lib/z.json": "{}",
    }
    assert targets(files, "src/main.ts") == {"src/a.ts", "src/dir/index.tsx", "lib/z.js"}
    assert targets(files, "src/a.ts") == set()
    assert targets(files, "src/dir/index.tsx") == {"src/index.ts"}
    assert targets(files, "lib/z.js") == {"lib/z.json"}


def test_workspace_packages_and_tsconfig_paths() -> None:
    files = {
        "packages/core/package.json": json.dumps({"name": "@x/core", "main": "dist/index.js"}),
        "packages/core/src/index.ts": "",
        "packages/core/src/extra.ts": "",
        "packages/app/package.json": json.dumps({"name": "app"}),
        "packages/app/tsconfig.json": '{"compilerOptions": {"paths": {"~/*": ["./src/*"], "~/a": ["./b"]}}}',
        "packages/app/src/main.ts": "import '@x/core'; import '@x/core/extra'; import '~/view'; import '~/a'",
        "packages/app/src/view.ts": "",
        "packages/app/b.ts": "",
        "other/file.ts": "import '~/view'; import 'app'",
    }
    assert targets(files, "packages/app/src/main.ts") == {
        "packages/core/src/index.ts", "packages/core/src/extra.ts",
        "packages/app/src/view.ts", "packages/app/b.ts",
    }  # fmt: skip
    # A package name works everywhere, tsconfig paths only below their folder.
    assert targets(files, "other/file.ts") == {"packages/app/src/main.ts"}


def test_edges_follow_the_snapshots() -> None:
    files = {"main.py": "import mod", "mod.py": "", "mod/__init__.py": ""}
    masks = {"main.py": 0b11110, "mod.py": 0b00111, "mod/__init__.py": 0b01100}
    assert edges(files, masks) == {
        ("main.py", "mod.py"): 0b00110,
        ("main.py", "mod/__init__.py"): 0b01000,  # only where mod.py no longer exists
    }


@pytest.mark.parametrize(("mask", "ranges"), [(0, []), (0b1, [(0, 0)]), (0b1101110, [(1, 3), (5, 6)])])
def test_mask_ranges(mask: int, ranges: list[tuple[int, int]]) -> None:
    assert list(mask_ranges(mask)) == ranges


@given(st.sets(st.integers(0, 119)))
def test_mask_ranges_round_trip(bits: set[int]) -> None:
    ranges = list(mask_ranges(sum(1 << bit for bit in bits)))
    assert {bit for first, last in ranges for bit in range(first, last + 1)} == bits
    assert all(a[1] + 1 < b[0] for a, b in itertools.pairwise(ranges))

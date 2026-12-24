from __future__ import annotations

import pytest

from codecity.engine.manifests import package_aliases, tsconfig_aliases
from codecity.engine.parse import ImportRef, Kind, kind_of, parse

PYTHON = b"""\
import os, a.b as c
from . import x
from ..p.q import (y as z,
                   w)
from m import *
from __future__ import annotations
if top: pass                                    # if, in the module's own code
def f(a):                                       # function 1
    if a and b or c: pass                       # if, and, or
    elif d: pass                                # elif
    for i in [j for j in k if j]: pass          # for, comprehension for, comprehension if
    def g():                                    # function 2
        while 1: pass                           # while
    try: pass
    except E: pass                              # except
    match a:
        case 1: pass                            # case
        case 2 | 3 if q: pass                   # case, guard
        case _: pass                            # a bare wildcard is an else: not counted
    return 1 if a else 2                        # conditional expression
class K:
    async def m(self): from late import n       # function 3
"""


def test_python() -> None:
    facts = parse(PYTHON, 24, "python")
    assert (facts.loc, facts.functions, facts.complexity) == (24, 3, 1 + 3 + 14)
    assert facts.parsed and not facts.has_errors
    assert set(facts.imports) == {
        ImportRef("os"),
        ImportRef("a.b"),
        ImportRef(".", ("x",)),
        ImportRef("..p.q", ("w", "y")),
        ImportRef("m"),
        ImportRef("late", ("n",)),
    }


TYPESCRIPT = b"""\
import a from "./a"; import type { B } from './b'; import './side-effect';
export * from "./c"; export { d } from './d';
import e = require('./e'); const f = require('./f'); const g = await import("./g");
notRequire('./no'); require(variable); import(`./${dynamic}`);
if (top) {}
class Q {
  m(): void;
  m() { return a ?? b }
  p = () => { a ||= 1; switch (q) { case 1: case 2: default: } }
}
function overload(): void;
"""


def test_typescript() -> None:
    facts = parse(TYPESCRIPT, 11, "typescript")
    assert [ref.module for ref in facts.imports] == [
        "./a", "./b", "./c", "./d", "./e", "./f", "./g", "./side-effect",
    ]  # fmt: skip
    assert (facts.functions, facts.complexity) == (2, 1 + 2 + 5)


JSX = b"""\
export default function App() {
  for (const x of y) { do {} while (0) }
  try { f() } catch { return x ? <b>{a && b}</b> : null }
}
function* gen() { for (;;) {} for (a in b) {} while (1) {} }
const o = { method() {}, async arrow: async () => {}, old: function () { return a || b } };
"""


def test_javascript_with_jsx() -> None:
    facts = parse(JSX.replace(b"async arrow", b"arrow"), 6, "javascript")
    assert not facts.has_errors
    assert (facts.functions, facts.complexity) == (5, 1 + 5 + 9)


def test_broken_source_is_flagged_not_fatal() -> None:
    facts = parse(b"def f(:\n  )) if\n\x00\xff", 3, "python")
    assert facts.parsed and facts.has_errors


def test_deep_nesting_does_not_crash() -> None:
    assert parse(b"(" * 20_000, 1, "javascript").parsed
    assert parse(b"x = " + b"[" * 20_000, 1, "python").parsed


@pytest.mark.parametrize(
    ("path", "kind"),
    [
        ("a.jsx", "javascript"),
        ("a.js", "javascript"),
        ("a.tsx", "tsx"),
        ("p/package.json", "package"),
        ("tsconfig.build.json", "tsconfig"),
        ("data.json", "text"),
    ],
)
def test_kind(path: str, kind: Kind) -> None:
    assert kind_of(path) == kind


def test_package_entries() -> None:
    data = b'{"name": "@x/core", "main": "dist/i.js", "exports": {".": {"import": "./esm.js"}, "./sub": 1}}'
    name, deep = package_aliases(data)
    assert name.pattern == "@x/core"
    assert name.targets[:3] == ("./esm.js", "dist/i.js", "src/index")
    assert deep.pattern == "@x/core/*"


@pytest.mark.parametrize("data", [b"", b"[]", b"{", b'{"name": 3}', b"\xff\xfe", b"[" * 100_000])
def test_odd_manifests_are_ignored(data: bytes) -> None:
    assert package_aliases(data) == ()
    assert tsconfig_aliases(data) == ()


def test_tsconfig_with_comments() -> None:
    data = b"""{ // comment
      "compilerOptions": { "baseUrl": "./src", /* "paths": 1, */
        "paths": { "@/*": ["app/*", "lib//*"], }, // trailing comma, and // inside a string
      },
    }"""
    aliases = tsconfig_aliases(data)
    assert [(a.pattern, a.targets) for a in aliases] == [
        ("@/*", ("./src/app/*", "./src/lib//*")),
        ("*", ("./src/*",)),
    ]


def test_comments_between_a_comma_and_the_next_item_keep_the_comma() -> None:
    data = (
        b'{"compilerOptions": {"strict": true, /* one */ /* two */\n// three\n"baseUrl": "lib" /* end */, }}'
    )
    assert [(a.pattern, a.targets) for a in tsconfig_aliases(data)] == [("*", ("lib/*",))]

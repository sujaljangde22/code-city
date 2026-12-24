"""Repositories control this text, so no pattern may take more than linear time on it.

Several of these inputs hung an earlier, backtracking pattern; the rest are close relatives.
"""

from __future__ import annotations

import time
from collections.abc import Callable

import pytest

from codecity.engine.authors import AuthorTable
from codecity.engine.bugfix import is_bug_fix
from codecity.engine.manifests import package_aliases, tsconfig_aliases

SIZE = 1_000_000
UNITS = ["/* a */ /* b */\n", ", ", ",/**/", "/*", "/***", '"', '"\\', '\\"', "//\n", " "]
AUTHORS = ["@", "a@", "a@a.", "a.", "<", "<>", "( ", "a "]
MESSAGES = ["fix ", "#1, ", "issue 1 and ", "merge ", "a ", "0.0", "fix the a a a ", "update a docs ", " "]


def seconds(call: Callable[[], object]) -> float:
    started = time.process_time()
    call()
    return time.process_time() - started


@pytest.mark.parametrize("unit", UNITS)
@pytest.mark.parametrize("read", [tsconfig_aliases, package_aliases])
def test_manifests(read: Callable[[bytes], object], unit: str) -> None:
    data = ('{"a": 1,' + unit * (SIZE // len(unit))).encode()
    assert seconds(lambda: read(data)) < 2


@pytest.mark.parametrize("unit", AUTHORS)
def test_author_names(unit: str) -> None:
    table = AuthorTable()
    assert seconds(lambda: table.add(unit * (SIZE // len(unit)), "someone@example.com")) < 2
    assert all(len(name) <= 100 for name in table.finish()[0])


@pytest.mark.parametrize("unit", MESSAGES)
def test_commit_messages(unit: str) -> None:
    message = "fix " + unit * (SIZE // len(unit))
    assert seconds(lambda: is_bug_fix(message, ["a.py"])) < 2

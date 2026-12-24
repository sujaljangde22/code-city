import time

import pytest

from codecity.engine.bugfix import changes_product, claims_fix, is_bug_fix

FIXES = [
    "Fix crash when the config is empty",
    "fixed a bug in the router",
    "Fixes #12",
    "Handle empty bodies\n\nFixes #12",
    "Handle empty bodies\n\nfixes https://github.com/a/b/issues/12",
    "Fixed #123 -- Made the admin respect list_display.",
    "Fixed #123, #124 -- Fixed crash in lookups.",
    "Refs #123 -- Fixed regression in ordering.",
    "fix(runtime): style binding edge case",
    "fix!: restore the old return value",
    "Fix crash in test client",
    "Avoid infinite recursion in __repr__",
    "Fix prefix handling",
    "CVE-2024-1234: escape the title",
]
OTHERS = [
    "",
    "Add fixture for users",
    "Change the prefix",
    "Fix typo",
    "Fixed a typo in the docs",
    "Typo fix",
    "Small doc fixes",
    "Fix lint",
    "fix flake8 warnings",
    "Fixed formatting",
    "Fix the tests on Windows",
    "Fixed two session tests",
    "Fix CI",
    "Add test for regression in parser",
    "Bugfix release 1.2.3",
    "Release 1.2.3",
    "v1.2.3",
    "Bump version to 2.0 after bug fixes",
    "Merge branch 'fix-crash'",
    "Merge pull request #1 from someone/fix-crash\n\nFix crash",
    'Revert "Fix crash"',
    "feat: fix up the new parser",
    "chore: fix build",
    "docs: fix example",
    "fix(deps): update all",
    "fix: typo",
    "Fixed #123 -- Added a widget for colours.",
    "Add a colour widget\n\nFixes #123",
    "Added a colour widget, fixes #123",
    "Use fixed-width columns",
    "Update the bug report template",
]


@pytest.mark.parametrize("message", FIXES)
def test_fixes(message: str) -> None:
    assert claims_fix(message)


@pytest.mark.parametrize("message", OTHERS)
def test_other_commits(message: str) -> None:
    assert not claims_fix(message)


@pytest.mark.parametrize(
    ("paths", "expected"),
    [
        (["src/app.py"], True),
        (["docs/guide.rst", "src/app.py"], True),
        (["docs/conf.py", "README.md", "CHANGES"], False),
        (["tests/test_app.py"], False),
        (["examples/demo/app.js"], False),
        ([".github/workflows/ci.yml", ".travis.yml", "tox.ini"], False),
        (["package-lock.json"], False),
        ([], False),
    ],
)
def test_a_fix_has_to_change_the_product(paths: list[str], expected: bool) -> None:
    assert changes_product(paths) is expected
    assert is_bug_fix("Fix crash", paths) is expected


@pytest.mark.parametrize("unit", ["fix a ", "#1 ", "a/", "https://", "gh", "1.", "add a ", "a-"])
def test_hostile_messages_are_quick(unit: str) -> None:
    started = time.perf_counter()
    claims_fix(unit * 500_000)
    claims_fix("subject\n\n" + unit * 500_000)
    assert time.perf_counter() - started < 0.5

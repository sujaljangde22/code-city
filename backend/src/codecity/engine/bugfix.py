"""Decides from a commit message whether the commit fixes a bug.

A keyword heuristic, tuned to be conservative. Its measured precision and recall are in
docs/BUGFIX_LABELS.md. The rules, in order:

1. Merges, reverts, releases and version bumps are not fixes.
2. A conventional-commit type decides when there is one: `fix:` is a fix, `feat:` or `docs:` is not.
   `fix(deps):`, `fix(test):` and `fix: typo` are not either.
3. Ticket references are set aside. Many projects write "Fixed #123 -- " on every ticket, features
   included, so on its own it only says that something was closed.
4. A commit about tests, docs, typos, formatting, lint, CI or packaging is not a bug fix.
5. What is left of the subject is a fix if it talks about fixing something or names a defect.
6. Otherwise "fixes #123" anywhere in the message counts, unless the subject announces new work.

A message can only say what was fixed as far as its author bothered to. So a commit must also change
the product: one that touches nothing but docs, tests, examples, CI or lockfiles is never a bug fix.
"""

from __future__ import annotations

import re
from collections.abc import Iterable

from codecity.engine.classify import is_generated, is_test, language
from codecity.engine.model import Lang

_I = re.IGNORECASE
# A hostile message can be megabytes long, and some patterns are quadratic.
_MAX_MESSAGE = 10_000
_MAX_SUBJECT = 500

_NOT_A_FIX = re.compile(
    r"""^\W*(?:
        merge\b(?=.*\b(?:branch|pull\ request|tag|commit|into|from|remote|pr|upstream|master|main)\b)
      | revert(?:s|ed|ing)?\b
      | (?:bump|release[sd]?|prepar(?:e|ing)|start(?:ing)?|begin)\b.*(?:\bversion\b|\brelease\b|\d+\.\d+)
      | v?\d+\.\d+[\w.\-]*\W*$
    )""",
    _I | re.VERBOSE,
)

_CONVENTIONAL = re.compile(r"^(?P<type>[a-z]+)(?:\((?P<scope>[^)]*)\))?!?:\s", _I)
_FIX_TYPES = frozenset({"fix", "bugfix", "hotfix", "bug"})
_OTHER_TYPES = frozenset(
    {"build", "chore", "ci", "deps", "dev", "docs", "doc", "dx", "example", "examples", "feat", "feature"}
    | {"format", "lint", "perf", "refactor", "release", "style", "test", "tests", "types", "typo", "wip"}
    | {"workflow"}
)
_SIDE_SCOPE = re.compile(
    r"(?:dev-?)?deps(?:-dev)?|docs?|tests?|testing|ci|build|lint|typos?|readme|changelog", _I
)
_TRIVIAL_REST = re.compile(
    r"^\W*(?:fix(?:es|ed)?\s+)?(?:\S+\s+)?(?:typos?|lint\w*|docs?|readme\S*|changelog|tests?|ci|formatting)\b",
    _I,
)

_REFERENCE = (
    r"(?:(?:issues?|tickets?|bugs?|pr|gh)\W{0,2})?"
    r"(?:\b[\w.\-]{1,60}/[\w.\-]{1,60}(?=\#)|https?://\S{1,200}/(?=\d))?(?:\#|gh-|(?<=/))\d+"
)
_TICKET = re.compile(
    rf"(?:\bthis\s+)?(?:\b(?P<verb>fix(?:e[sd])?|close[sd]?|resolve[sd]?|refs?|see)\b\W*)?"
    rf"{_REFERENCE}(?:\s*(?:,|&|and)\s*(?:refs?\s*)?{_REFERENCE})*",
    _I,
)

_SIDE_WORK = (
    r"(?:typo\w*|mistype\w*|spelling|misspell\w*|gramma\w*|wording|punctuation|capitali[sz]ation|"
    r"lint\w*|flake8|flakes?|pep-?8|pep-?257|pyflakes|pylint|ruff|black|isort|eslint|prettier|mypy|pyright|"
    r"formatting|indentations?|white\s?space|trailing\s+\w+|(?:code|coding)\s+style|style\s+(?:issues?|nits?|guide)|"
    r"docs?|docum\w+|docstrings?|comments?|readme\S*|markdown|change\s?log\S*|release\s+notes?|history\.\w+|"
    r"contributing\S*|authors|license|copyright|sphinx|re?st|markup|(?:broken|dead)\s+links?|links?\s+(?:in|to)|"
    r"tests?|test_\w+\S*|testing|testsuite|unit\s?tests?|specs?|ci|travis\S*|appveyor|circleci|github\s+actions?|"
    r"workflows?|tox\S*|coverage|benchmarks?|builds?|makefile|setup\.py|packaging|requirements|submodules?|"
    r"examples?|tutorials?|typing|types|type\s+(?:hints?|annotations?|checks?)|annotations?|"
    r"(?:unused\s+)?imports?\s+(?:order\w*|sorting)|deprecation\s+warnings?|merge\s+\w+|merge|conflicts?|"
    r"translations?|locale)"
)
# "test client" and the like are products, not tests.
_PRODUCT = r"(?!\s+(?:clients?|runners?|frameworks?|utils|mode|databases?|settings|labels?|formats?)\b)"
_WORDS = r"(?:(?!because|when|if|with|caused|so\b|that\b|for\b|and\b|by\b)[\w'`\"./()\[\]*:,\-]+\s+)"
_CORRECTING = r"(?:fix(?:e[sd]|ing|up)?|correct(?:ed|s|ing)?|repair(?:ed|s)?)"
_SIDE_FIX = re.compile(
    rf"\b{_CORRECTING}\b\W+{_WORDS}{{0,4}}?{_SIDE_WORK}\b{_PRODUCT}"
    rf"|\b{_SIDE_WORK}\s+(?:\w+\s+)?(?:fix\w*|corrections?)\b"
    rf"|^\W*(?:add|creat|improv|updat|extend|mov|remov|clean|clarif|skip|renam|re?writ|refactor|convert|more|new"
    rf"|better|tweak|regress|simplif|ignor|split|enabl|disabl|us|port|mark|expand|includ|mention|link|not|chang)"
    rf"\w*\s+{_WORDS}{{0,4}}?{_SIDE_WORK}\b{_PRODUCT}"
    rf"|\b(?:in|to|of|on)\s+(?:the\s+)?{_WORDS}{{0,2}}?(?:docs?|docum\w+|docstrings?|comments?|readme\S*|"
    rf"change\s?log\S*|tests?|test_\w+|release\s+notes?|tutorials?|test\s?suite)\b{_PRODUCT}"
    rf"|^\W*(?:docs?|tests?|ci|travis|typos?|changelog)\b\s*[:\-\]]",
    _I,
)
_FALSE_FRIENDS = re.compile(
    r"\bbug-?\s?fix(?:es)?\s+(?:release|version|branch)\w*|\bbug\s*(?:tracker|report|template|bounty)\w*"
    r"|\bfixed[\s\-]+(?:width|size[sd]?|length|point|position\w*|offset|version|number|order|seed)"
    r"|\bbug\s+triage\b|\bcrash\s+(?:course|report)\w*",
    _I,
)
_FIXING = re.compile(r"\b(?:fix(?:e[sd]|ing|up)?|hot-?fix\w*|bug-?fix\w*|corrected|repair(?:ed|s)?)\b", _I)
_DEFECT = re.compile(
    r"\b(?:bugs?|regressions?|crash(?:es|ed|ing)?|segfaults?|dead-?locks?|race\s+conditions?|"
    r"memory\s+leaks?|(?:file\s+)?descriptor\s+leaks?|infinite\s+(?:loop|recursion)|"
    r"[a-z]*(?:Error|Exception)\s+(?:when|if|in|on|for|with|caused)|"
    r"vulnerabilit(?:y|ies)|CVE-\d+-\d+|XSS)\b",
    _I,
)
_NEW_WORK = re.compile(
    r"^\W*(?:\[[^\]]*\]\s*)?(?:add(?:s|ed|ing)?|allow(?:s|ed|ing)?|implement\w*|support(?:s|ed|ing)?|"
    r"introduc\w+|enabl\w+|enhanc\w+|deprecat\w+|document\w*|refactor\w*|simplif\w+|renam\w+|"
    r"mov(?:e|es|ed|ing)|optimi[sz]\w+|improv\w+|updat\w+|upgrad\w+|bump\w*|drop(?:s|ped)?|remov\w+|clean\w*|"
    r"reorgani[sz]\w+|replac\w+|switch\w*|us(?:e|es|ed|ing)|creat\w+|extend\w*|expos\w+|clarif\w+|test\w*|"
    r"provid\w+|split\w*|convert\w*|chang\w+|increas\w+|new|expand\w*|link\w*|speed\w*|sped|reduc\w+|"
    r"tweak\w*|port\w*|doc\w*|unif\w+|rewr\w+|restructur\w+|modif\w+|modern\w+|includ\w+|list\w*|"
    r"mention\w*|pinn?\w*)\b",
    _I,
)

_SIDE_FOLDERS = frozenset(
    {"docs", "doc", "documentation", "example", "examples", "tutorial", "website", "benchmarks"}
    | {".github", ".circleci", ".gitlab", ".vscode", ".devcontainer"}
)
_SIDE_FILES = re.compile(
    r"^(?:\.(?!htaccess).*|appveyor\.ya?ml|azure-pipelines.*|tox\.ini|noxfile\.py|authors)$", _I
)


def is_bug_fix(message: str, paths: Iterable[str]) -> bool:
    """Whether a commit with this full message, changing these paths, fixes a bug in the product."""
    return claims_fix(message) and changes_product(paths)


def changes_product(paths: Iterable[str]) -> bool:
    return any(_is_product(path) for path in paths)


def _is_product(path: str) -> bool:
    *folders, name = path.lower().split("/")
    return not (
        language(path) is Lang.DOCS
        or is_test(path)
        or is_generated(path)
        or not _SIDE_FOLDERS.isdisjoint(folders)
        or _SIDE_FILES.match(name)
    )


def claims_fix(message: str) -> bool:
    """Whether the message alone reads like a bug fix."""
    message = message.strip()[:_MAX_MESSAGE]
    subject = message.partition("\n")[0][:_MAX_SUBJECT]
    if _NOT_A_FIX.match(subject):
        return False

    conventional = _CONVENTIONAL.match(subject)
    if conventional:
        kind = conventional["type"].lower()
        if kind in _OTHER_TYPES:
            return False
        if kind in _FIX_TYPES:
            trivial = _TRIVIAL_REST.match(subject[conventional.end() :])
            return not trivial and not _SIDE_SCOPE.fullmatch(conventional["scope"] or "")

    statement = _FALSE_FRIENDS.sub(" ", _TICKET.sub(" ", subject))
    if _SIDE_FIX.search(statement):
        return False
    announces_work = _NEW_WORK.match(statement) is not None
    if _DEFECT.search(statement) or (_FIXING.search(statement) and not announces_work):
        return True
    return not announces_work and any(
        (ticket["verb"] or "").lower().startswith("fix") for ticket in _TICKET.finditer(message)
    )

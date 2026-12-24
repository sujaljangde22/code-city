"""Author identities: merged by email in memory, reported by name only."""

from __future__ import annotations

import re
from collections import Counter

_WORD = re.compile(r"[^\s<>()\[\]]++")
_EMPTY_BRACKETS = re.compile(r"<\s*+>|\(\s*+\)|\[\s*+\]")
_MAX_NAME = 100


class AuthorTable:
    """People are told apart by email and shown under the name they used most often.

    Two people shown under the same name become one, because nobody reading the result could tell
    them apart.
    """

    def __init__(self) -> None:
        self._people: dict[str, int] = {}
        self._names: list[Counter[str]] = []

    def add(self, name: str, email: str) -> int:
        key = email.strip().lower() or f"name:{name}"
        person = self._people.setdefault(key, len(self._people))
        if person == len(self._names):
            self._names.append(Counter())
        self._names[person][_without_email(name)] += 1
        return person

    def finish(self) -> tuple[list[str], list[int]]:
        """Display names, and for each person returned by `add` the index of their name."""
        index: dict[str, int] = {}
        mapping = []
        for person, names in enumerate(self._names):
            name = max((n for n in names if n), key=lambda n: (names[n], n), default="")
            mapping.append(index.setdefault(name or f"Unnamed author {person + 1}", len(index)))
        return list(index), mapping


def _without_email(name: str) -> str:
    """Drops every word with an @ inside. A leading one is a handle and stays."""
    name = _WORD.sub(lambda word: "" if "@" in word[0][1:] else word[0], name)
    return " ".join(_EMPTY_BRACKETS.sub(" ", name).split())[:_MAX_NAME].rstrip()

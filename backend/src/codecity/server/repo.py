"""Turns what a person pasted into a repository on github.com, or refuses.

Nothing of the submitted text goes any further than this module: the URL given to git is
built again from the two validated parts.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

MAX_INPUT = 300

_OWNER = r"(?P<owner>[A-Za-z0-9][A-Za-z0-9_-]{0,38})"
_NAME = r"(?P<name>[A-Za-z0-9._][A-Za-z0-9._-]{0,99})"
_SHORT = re.compile(rf"{_OWNER}/{_NAME}")
# People paste the address bar, so a deeper page, a query and a fragment are tolerated and dropped.
_URL = re.compile(
    rf"(?i:https://github\.com)/{_OWNER}/{_NAME}"
    r"(?:/[A-Za-z0-9._~/-]*)?(?:\?[A-Za-z0-9._~=&-]*)?(?:#[A-Za-z0-9._~-]*)?"
)


class InvalidRepoUrl(ValueError):
    pass


@dataclass(frozen=True, slots=True)
class RepoRef:
    owner: str
    name: str

    @property
    def key(self) -> str:
        """GitHub names are case-insensitive, so this is what identifies a repository."""
        return f"{self.owner}/{self.name}".lower()

    @property
    def url(self) -> str:
        return f"https://github.com/{self.owner}/{self.name}.git"


def parse_repo(text: str) -> RepoRef:
    text = text.strip(" ")
    if len(text) > MAX_INPUT:
        raise InvalidRepoUrl("That address is too long.")
    # Checked first: case-insensitive matching would otherwise accept a few non-ASCII lookalikes.
    if not text.isascii() or not text.isprintable():
        raise InvalidRepoUrl("The address contains characters that GitHub addresses never have.")
    match = _SHORT.fullmatch(text) or _URL.fullmatch(text)
    if match is None or ".." in text:
        raise InvalidRepoUrl("Enter a public GitHub repository, like https://github.com/pallets/flask")
    name = match["name"].removesuffix(".git")
    if name in ("", ".") or name.endswith(".git"):
        raise InvalidRepoUrl("That is not a valid repository name.")
    return RepoRef(match["owner"], name)

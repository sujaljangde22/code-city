from __future__ import annotations

import re

import pytest
from hypothesis import given
from hypothesis import strategies as st

from codecity.server.repo import InvalidRepoUrl, parse_repo


@pytest.mark.parametrize(
    ("text", "owner", "name"),
    [
        ("https://github.com/pallets/flask", "pallets", "flask"),
        ("pallets/flask", "pallets", "flask"),
        ("  https://github.com/pallets/flask  ", "pallets", "flask"),
        ("https://github.com/pallets/flask/", "pallets", "flask"),
        ("https://github.com/pallets/flask.git", "pallets", "flask"),
        ("HTTPS://GitHub.com/Pallets/Flask", "Pallets", "Flask"),
        ("https://github.com/vuejs/core/tree/main/packages/runtime-dom", "vuejs", "core"),
        ("https://github.com/pallets/flask?tab=readme-ov-file#install", "pallets", "flask"),
        ("https://github.com/o/.github", "o", ".github"),
        ("https://github.com/a-b_c/d.e_f-g", "a-b_c", "d.e_f-g"),
        ("o/" + "n" * 100, "o", "n" * 100),
    ],
)
def test_accepts(text: str, owner: str, name: str) -> None:
    repo = parse_repo(text)
    assert (repo.owner, repo.name) == (owner, name)
    assert repo.url == f"https://github.com/{owner}/{name}.git"


HOSTILE = [
    "",
    " ",
    "/",
    "flask",
    "pallets/",
    "/flask",
    "pallets/flask/extra",
    # other schemes
    "http://github.com/o/r",
    "git://github.com/o/r",
    "ssh://git@github.com/o/r",
    "git@github.com:o/r.git",
    "file:///etc/passwd",
    "file://github.com/o/r",
    "ext::sh -c id",
    "ext::https://github.com/o/r",
    "javascript:alert(1)",
    "//github.com/o/r",
    # user info and ports
    "https://user@github.com/o/r",
    "https://user:pass@github.com/o/r",
    "https://github.com@evil.example/o/r",
    "https://github.com:443/o/r",
    "https://github.com:22/o/r",
    "https://github.com:@evil.example/o/r",
    # other hosts and lookalikes
    "https://evil.example/o/r",
    "https://github.com.evil.example/o/r",
    "https://evilgithub.com/o/r",
    "https://github.co/o/r",
    "https://github.com./o/r",
    "https://api.github.com/o/r",
    "https://gist.github.com/o/r",
    "https://gitlab.com/o/r",
    "https://127.0.0.1/o/r",
    "https://[::1]/o/r",
    "https://169.254.169.254/latest/meta-data",
    "https://localhost/o/r",
    "https://g\u0131thub.com/o/r",  # dotless i
    "https://g\u0130thub.com/o/r",  # matches "i" when case is ignored in Unicode
    "https://\u0261ithub.com/o/r",
    "https://github\u3002com/o/r",
    "https://github.com/\u043e/r",  # Cyrillic o
    "https://github.com\uff0fo/r",
    # control characters and white space
    "https://github.com/o/r\n",
    "https://github.com/o/r\r\nHost: evil.example",
    "https://github.com/o/r\x00",
    "https://github.com/o/r\x7f",
    "https://github.com/o\t/r",
    "https://github.com/o/r r",
    "\nhttps://github.com/o/r",
    "o/r\n",
    "https://github.com/o/\u202er",
    # options for git
    "--upload-pack=touch /tmp/x",
    "-o/r",
    "--upload-pack=x/r",
    "o/-r",
    "o/--upload-pack=x",
    "https://github.com/-o/r",
    "https://github.com/o/--config",
    # percent tricks and traversal
    "https://github.com/o%2Fr",
    "https://github.com/%6f/r",
    "https://github.com/o/r%00",
    "https://github.com/o/r%0a",
    "https://github.com/%2e%2e/r",
    "https://github.com/o/r?x=%0a",
    "https://github.com/../r",
    "https://github.com/o/..",
    "https://github.com/o/.",
    "https://github.com/o/r/../../x/y",
    "../..",
    "o/..",
    "./r",
    "https://github.com/o/a..b",
    # shapes that parsers disagree about
    "https:/github.com/o/r",
    "https:///github.com/o/r",
    "https://github.com//o/r",
    "https://github.com/o//r",
    "https://github.com\\o\\r",
    "https://github.com/o\\r",
    "https://evil.example\\@github.com/o/r",
    "https://github.com/o;id/r",
    "https://github.com/o/r;id",
    "https://github.com/$(id)/r",
    "https://github.com/o/`id`",
    "https://github.com/o/r|id",
    "https://github.com/o/r?next=https://evil.example",
    # names that GitHub cannot have
    "o/.git",
    "o/r.git.git",
    "https://github.com/" + "o" * 40 + "/r",
    "o/" + "n" * 101,
    "https://github.com/o/" + "n" * 5000,
]


@pytest.mark.parametrize("text", HOSTILE)
def test_refuses(text: str) -> None:
    with pytest.raises(InvalidRepoUrl):
        parse_repo(text)


@given(st.text(max_size=60) | st.from_regex(r"https://github\.com/[!-~]{1,20}/[!-~]{1,20}", fullmatch=True))
def test_whatever_is_accepted_becomes_a_plain_github_url(text: str) -> None:
    try:
        repo = parse_repo(text)
    except InvalidRepoUrl:
        return
    assert re.fullmatch(
        r"https://github\.com/[A-Za-z0-9][\w-]{0,38}/[A-Za-z0-9._][\w.-]{0,99}\.git", repo.url, re.A
    )
    assert ".." not in repo.url


def test_identity_ignores_case() -> None:
    assert parse_repo("Pallets/Flask").key == parse_repo("pallets/flask").key

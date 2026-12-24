from __future__ import annotations

import json
import os
import stat
import sys
from dataclasses import replace
from pathlib import Path

import pytest

from codecity.engine.model import AnalysisError
from codecity.server.repo import RepoRef
from codecity.worker.remote import CloneLimits, GitRemote, Remote, github
from worker.conftest import git

LIMITS = CloneLimits(lookup_timeout=20, clone_timeout=30, max_bytes=50_000_000, memory_bytes=1 << 31)


def local(path: Path) -> Remote:
    return Remote(f"file://{path}", protocol="file")


def remote(tmp_path: Path, limits: CloneLimits = LIMITS, check=lambda: None) -> GitRemote:
    work = tmp_path / "work"
    work.mkdir(exist_ok=True)
    return GitRemote(work, limits, check)


def test_clone_takes_the_default_branch_and_nothing_else(tmp_path: Path, upstream: Path) -> None:
    head = git(upstream, "rev-parse", "HEAD")
    client = remote(tmp_path)
    source, target = local(upstream), tmp_path / "work" / "repo.git"
    progress: list[tuple[float, str]] = []
    assert client.head(source) == head
    size = client.clone(source, target, lambda share, message: progress.append((share, message)))
    assert client.cloned_head(source, target) == head
    assert size > 1000
    assert git(target, "for-each-ref", "--format=%(refname)") == "refs/heads/trunk"
    assert git(target, "rev-parse", "--is-bare-repository") == "true"
    assert not (target / "hooks").exists()
    assert progress
    assert all(0 <= share <= 1 for share, _ in progress)


def test_an_empty_repository(tmp_path: Path) -> None:
    git(tmp_path, "init", "-q", "--bare", "empty.git")
    with pytest.raises(AnalysisError) as caught:
        remote(tmp_path).head(local(tmp_path / "empty.git"))
    assert (caught.value.code, caught.value.retryable) == ("empty_repo", False)


def test_a_missing_repository(tmp_path: Path) -> None:
    with pytest.raises(AnalysisError) as caught:
        remote(tmp_path).head(local(tmp_path / "nothing.git"))
    assert (caught.value.code, caught.value.retryable) == ("not_found", False)


@pytest.mark.parametrize("limit", [200_000, 2_900_000])
def test_a_clone_over_the_size_limit_is_stopped(tmp_path: Path, upstream: Path, limit: int) -> None:
    (upstream / "big.bin").write_bytes(os.urandom(3_000_000))
    git(upstream, "add", ".")
    git(upstream, "commit", "-qm", "big")
    limits = CloneLimits(20, 30, limit, 1 << 31)
    target = tmp_path / "work" / "repo.git"
    with pytest.raises(AnalysisError) as caught:
        remote(tmp_path, limits).clone(local(upstream), target, lambda *_: None)
    assert (caught.value.code, caught.value.retryable) == ("repo_too_large", False)


def test_only_the_protocol_of_the_remote_is_allowed(tmp_path: Path, upstream: Path) -> None:
    """The production resolver only makes https remotes, and then git refuses any other URL."""
    with pytest.raises(AnalysisError):
        remote(tmp_path).head(Remote(f"file://{upstream}"))
    marker = tmp_path / "marker"
    (tmp_path / "x").mkdir()
    with pytest.raises(AnalysisError):
        remote(tmp_path / "x").head(Remote(f"ext::sh -c touch% {marker}"))
    assert not marker.exists()


SHELL_ADDS = {"PATH", "PWD", "OLDPWD", "SHLVL", "_", "__CF_USER_TEXT_ENCODING"}
FAKE_GIT = """
import json, os, sys, time
with open({log!r}, "a") as log:
    print(json.dumps({{"argv": sys.argv[1:], "env": dict(os.environ)}}), file=log)
sys.stderr.write({stderr!r})
time.sleep({seconds})
if "ls-remote" in sys.argv:
    print("{sha}\\tHEAD")
sys.exit({code})
"""


@pytest.fixture
def fake_git(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    log = tmp_path / "work" / "log"

    def install(stderr: str = "", code: int = 0, seconds: float = 0) -> Path:
        folder = tmp_path / "work" / "bin"  # the sandbox lets git run from there
        folder.mkdir(parents=True)
        program, script = folder / "git.py", folder / "git"
        program.write_text(
            FAKE_GIT.format(log=str(log), stderr=stderr, sha="a" * 40, code=code, seconds=seconds)
        )
        script.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{program}" "$@"\n')
        script.chmod(script.stat().st_mode | stat.S_IXUSR)
        monkeypatch.setenv("PATH", f"{folder}{os.pathsep}{os.environ['PATH']}")
        return log

    return install


def test_what_git_is_given(tmp_path: Path, fake_git, monkeypatch: pytest.MonkeyPatch) -> None:
    secrets = {
        "CODECITY_DATABASE_URL": "postgresql://secret", "GIT_SSL_NO_VERIFY": "1", "GIT_PROXY_COMMAND": "x",
        "GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "http.proxy", "GIT_CONFIG_VALUE_0": "evil",
        "https_proxy": "http://evil", "LD_PRELOAD_X": "x", "SSH_AUTH_SOCK": "/agent",
    }  # fmt: skip
    for name, value in secrets.items():
        monkeypatch.setenv(name, value)
    log = fake_git()
    client = remote(tmp_path)
    source, target = github(RepoRef("pallets", "flask")), tmp_path / "work" / "repo.git"
    client.head(source)
    client.clone(source, target, lambda *_: None)
    lookup, clone = (json.loads(line) for line in log.read_text().splitlines())

    url = "https://github.com/pallets/flask.git"
    assert lookup["argv"][-4:] == ["ls-remote", "--", url, "HEAD"]
    start = clone["argv"].index("clone")
    assert clone["argv"][start:] == [
        "clone", "--bare", "--no-tags", "--single-branch", "--no-local", "--template=", "--progress", "--",
        url, str(target),
    ]  # fmt: skip
    config = clone["argv"][1:start:2]
    assert set(clone["argv"][0:start:2]) == {"-c"}
    for expected in ("http.followRedirects=false", "credential.helper=", "core.hooksPath=/dev/null",
                     "submodule.recurse=false"):  # fmt: skip
        assert expected in config

    home = str(tmp_path / "work" / "home")
    environment = {k: v for k, v in clone["env"].items() if k not in SHELL_ADDS}
    assert environment == {
        "HOME": home, "XDG_CONFIG_HOME": home, "TMPDIR": home, "LC_ALL": "C",
        "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_ALLOW_PROTOCOL": "https",
        "GIT_PROTOCOL_FROM_USER": "0", "GIT_TERMINAL_PROMPT": "0", "GIT_ASKPASS": "", "SSH_ASKPASS": "",
        "GIT_LFS_SKIP_SMUDGE": "1",
    }  # fmt: skip


@pytest.mark.parametrize(
    ("stderr", "code", "retryable"),
    [
        (
            "fatal: could not read Username for 'x': terminal prompts disabled",
            "not_found",
            False,
        ),
        ("remote: Repository not found.\nfatal: repository 'x' not found", "not_found", False),
        ("fatal: unable to access 'x': The requested URL returned error: 403", "not_found", False),
        ("fatal: unable to access 'x': The requested URL returned error: 301", "not_found", False),
        ("fatal: unable to access 'x': The requested URL returned error: 429", "internal", True),
        ("fatal: unable to access 'x': The requested URL returned error: 503", "internal", True),
        ("fatal: unable to access 'x': Could not resolve host: github.com", "internal", True),
        (
            "error: RPC failed; curl 92 HTTP/2 stream 5 broke\nfatal: early EOF",
            "internal",
            True,
        ),
        (
            "fatal: write error: File too large\nfatal: fetch-pack: invalid index-pack output",
            "repo_too_large",
            False,
        ),
        ("fatal: write error: No space left on device", "repo_too_large", False),
    ],
)
def test_failures_are_told_apart(tmp_path: Path, fake_git, stderr: str, code: str, retryable: bool) -> None:
    fake_git(stderr, 128)
    client = remote(tmp_path)
    with pytest.raises(AnalysisError) as caught:
        client.clone(github(RepoRef("o", "r")), tmp_path / "work" / "repo.git", lambda *_: None)
    assert (caught.value.code, caught.value.retryable) == (code, retryable)


def test_an_answer_that_does_not_come_is_worth_a_retry(tmp_path: Path, fake_git) -> None:
    fake_git("", 0, seconds=30)
    client = remote(tmp_path, replace(LIMITS, lookup_timeout=1))
    with pytest.raises(AnalysisError) as caught:
        client.head(github(RepoRef("o", "r")))
    assert (caught.value.code, caught.value.retryable) == ("internal", True)


@pytest.mark.network
def test_github_for_real(tmp_path: Path) -> None:
    client = remote(tmp_path)
    assert len(client.head(github(RepoRef("octocat", "Hello-World")))) == 40
    renamed, current = RepoRef("strongloop", "express"), RepoRef("expressjs", "express")
    assert client.head(github(renamed)) == client.head(github(current))
    with pytest.raises(AnalysisError) as caught:
        client.head(github(RepoRef("octocat", "this-repository-does-not-exist-7f3a")))
    assert caught.value.code == "not_found"

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest
from server.live import read_events, serve

from codecity.worker.analysis import AnalysisLimits
from codecity.worker.errors import ShuttingDown
from codecity.worker.remote import CloneLimits, Remote
from codecity.worker.runner import JobLimits, JobRunner
from worker import samples
from worker.conftest import git

FAKE_ENGINE = Path(__file__).parent / "fake_engine.py"
CLONE = CloneLimits(lookup_timeout=20, clone_timeout=30, max_bytes=50_000_000, memory_bytes=1 << 31)


@pytest.fixture
def run_job(sql, make_queue, upstream: Path, tmp_path: Path, caplog):
    """Queue a job for `upstream`, run it with the fake engine in some mode, return (state, code)."""

    def run(mode: str, *, timeout: float = 20, check=lambda: None, clone: CloneLimits = CLONE, repo=upstream):
        caplog.set_level("INFO", "codecity.job")
        queue = make_queue()
        sql.execute("INSERT INTO jobs (owner, name) VALUES ('o', 'r') ON CONFLICT DO NOTHING")
        limits = JobLimits(clone, AnalysisLimits(timeout, 1 << 31, 1, 1000, 1000))
        scratch = tmp_path / "scratch"
        scratch.mkdir(exist_ok=True)
        runner = JobRunner(
            queue, limits, scratch, engine_version="test",
            resolve=lambda _: Remote(f"file://{repo}", protocol="file"),
            command=(sys.executable, "-I", str(FAKE_ENGINE), mode),
        )  # fmt: skip
        claim = queue.claim()
        assert claim is not None
        runner.run(claim, check)
        assert list(scratch.iterdir()) == []
        return sql.execute("SELECT state, error_code FROM jobs ORDER BY created_at DESC").fetchone()

    return run


def messages(sql) -> list[str]:
    rows = sql.execute("SELECT data ->> 'message' FROM job_events ORDER BY id").fetchall()
    return [message or "" for (message,) in rows]


def test_a_job_from_submission_to_city(sql, run_job, upstream: Path, caplog) -> None:
    head = git(upstream, "rev-parse", "HEAD")
    assert run_job("ok") == ("succeeded", None)
    rows = sql.execute("SELECT type, data FROM job_events ORDER BY id").fetchall()
    kinds = [kind for kind, _ in rows]
    chunks = [data for kind, data in rows if kind == "chunk"]
    assert kinds[0] == "progress"
    assert kinds[-1] == "done"
    assert [(c["seq"], c["kind"], c.get("district")) for c in chunks] == [
        (0, "skeleton", None), (1, "district", 1), (2, "district", 0),
    ]  # fmt: skip
    progress = [data["progress"] for kind, data in rows if kind == "progress"]
    assert progress == sorted(progress)
    assert rows[-1][1]["city"]["sha"] == head
    city = sql.execute("SELECT files, commits, first_commit, last_commit, engine FROM cities").fetchone()
    assert city == (2, 2, 100, 200, "test")
    entry = caplog.records[-1].fields
    assert entry["outcome"] == "succeeded"
    assert set(entry["ms"]) == {"lookup", "clone", "analysis", "publish", "total"}
    assert "o/r" not in str(entry)


def test_the_same_commit_is_served_from_the_cache(sql, run_job, upstream: Path) -> None:
    run_job("ok")
    assert run_job("crash") == ("succeeded", None)  # the engine would have failed, had it been started
    git(upstream, "commit", "-q", "--allow-empty", "-m", "third")
    assert run_job("ok") == ("succeeded", None)
    assert sql.execute("SELECT count(*) FROM cities").fetchone() == (2,)


@pytest.mark.parametrize(
    ("mode", "code", "reason"),
    [
        ("crash", "internal", "exit status -11, no result"),
        ("killed", "internal", "killed by the system"),
        ("memory", "repo_too_large", None),
        ("too_many_commits", "too_many_commits", None),
        ("garbage", "internal", "protocol: "),
        ("flood", "internal", "protocol: message R is too long"),
        ("silent", "internal", "exit status 0, no result"),
        ("other_repo", "internal", "protocol: result is about another repository"),
        ("bug", "internal", "ValueError at child.py:"),
    ],
)
def test_a_misbehaving_analysis_fails_its_job(
    sql, run_job, caplog, mode: str, code: str, reason: str | None
) -> None:
    assert run_job(mode) == ("failed", code)
    fields = caplog.records[-1].fields
    assert fields["outcome"] == "failed"
    assert (fields.get("reason") or "").startswith(reason or "")
    assert "private text" not in " ".join(messages(sql)) + caplog.text
    assert sql.execute("SELECT count(*) FROM cities").fetchone() == (0,)


def test_the_worker_goes_on_after_a_crash(run_job) -> None:
    assert run_job("crash") == ("failed", "internal")
    assert run_job("ok") == ("succeeded", None)


def test_timeout_leaves_no_process_behind(sql, run_job) -> None:
    assert run_job("hang", timeout=2) == ("failed", "timeout")
    told = next(message for message in messages(sql) if message.startswith("pids"))
    pids = [int(pid) for pid in told.split()[1:]]
    deadline = time.monotonic() + 5
    for pid in pids:
        while True:
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                break
            assert time.monotonic() < deadline, "a process survived"
            time.sleep(0.02)


def test_the_engine_sees_no_secret(sql, run_job, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CODECITY_DATABASE_URL", "postgresql://secret")
    run_job("environment")
    told = next(message for message in messages(sql) if "PATH" in message)
    assert set(told.split()) - {"__CF_USER_TEXT_ENCODING"} == {
        "HOME",
        "LC_ALL",
        "OPENBLAS_NUM_THREADS",
        "PATH",
        "TMPDIR",
    }


def test_a_repository_over_the_size_limit(sql, run_job, upstream: Path) -> None:
    (upstream / "big.bin").write_bytes(os.urandom(2_000_000))
    git(upstream, "add", ".")
    git(upstream, "commit", "-qm", "big")
    assert run_job("ok", clone=CloneLimits(20, 30, 1_000_000, 1 << 31)) == ("failed", "repo_too_large")


def test_shutdown_hands_the_job_back(sql, run_job) -> None:
    started = time.monotonic()

    def check() -> None:
        if time.monotonic() > started + 1.5:
            raise ShuttingDown

    assert run_job("hang", check=check) == ("queued", None)
    assert sql.execute("SELECT failures, attempt FROM jobs").fetchone() == (0, 1)


def test_a_job_taken_over_is_dropped_without_a_word(sql, run_job, caplog) -> None:
    def check() -> None:
        sql.execute("UPDATE jobs SET attempt = attempt + 1 WHERE stage = 'parse' AND attempt = 1")

    run_job("slow", check=check, timeout=1.5)
    assert sql.execute("SELECT state, attempt FROM jobs").fetchone() == ("running", 2)
    assert caplog.records[-1].fields["outcome"] == "lease_lost"


WORKER = """
import sys
from pathlib import Path
from codecity.worker.config import WorkerSettings
from codecity.worker.main import serve
from codecity.worker.remote import Remote

database, upstream, scratch, engine, mode = sys.argv[1:]
settings = WorkerSettings(database_url=database, scratch_dir=Path(scratch), lease_seconds=1, poll_seconds=0.2,
                          backoff_seconds=0.1)
serve(settings, resolve=lambda _: Remote(f"file://{upstream}", protocol="file"),
      command=(sys.executable, "-I", engine, mode))
"""


@pytest.fixture
def start_worker(database: str, upstream: Path, tmp_path: Path):
    started = []

    def start(mode: str) -> subprocess.Popen[str]:
        arguments = [database, str(upstream), str(tmp_path), str(FAKE_ENGINE), mode]
        command = [sys.executable, "-c", WORKER, *arguments]
        started.append(subprocess.Popen(command, stdout=subprocess.PIPE, text=True))
        return started[-1]

    yield start
    for process in started:
        process.kill()
        process.communicate()


def test_a_killed_worker_and_a_browser_that_watches(database: str, start_worker) -> None:
    """The first worker dies in the middle; the second finishes. The stream shows one story."""
    first = start_worker("slow")
    with serve(database) as live:
        job = live.http.post("/api/jobs", json={"url": "o/r"}).json()["job"]["id"]
        seen = []
        with live.http.stream("GET", f"/api/jobs/{job}/events") as response:
            for event in read_events(response.iter_lines()):
                seen.append(event)
                if event.data.get("kind") == "district":
                    break
        old_chunk = next(e.data["url"] for e in seen if e.type == "chunk")
        assert live.http.get(old_chunk).status_code == 200
        first.send_signal(signal.SIGKILL)
        first.wait()
        start_worker("ok")
        resume = {"Last-Event-ID": str(seen[-1].id)}
        with live.http.stream("GET", f"/api/jobs/{job}/events", headers=resume) as response:
            seen += read_events(response.iter_lines())

        ids = [event.id for event in seen]
        assert ids == sorted(set(ids))
        retry = next(i for i, event in enumerate(seen) if event.type == "retry")
        assert seen[retry].data == {"attempt": 2}
        chunks = [event.data for event in seen[retry:] if event.type == "chunk"]
        assert [c["kind"] for c in chunks] == ["skeleton", "district", "district"]
        assert seen[-1].type == "done"
        assert live.http.get(old_chunk).status_code == 404
        sha = seen[-1].data["city"]["sha"]
        assert live.http.get(chunks[0]["url"]).content == samples.skeleton("o", "r", sha)
        assert live.http.get(seen[-1].data["city"]["url"]).content == samples.city("o", "r", sha)
        assert live.http.get(f"/api/jobs/{job}").json()["job"]["city"] == seen[-1].data["city"]


def test_sigterm_hands_the_job_back_quickly(database: str, sql, start_worker) -> None:
    worker = start_worker("slow")
    sql.execute("INSERT INTO jobs (owner, name) VALUES ('o', 'r')")
    sql.execute("SELECT pg_notify('codecity_jobs', '')")
    deadline = time.monotonic() + 15
    while sql.execute("SELECT count(*) FROM chunks").fetchone() != (2,):
        assert time.monotonic() < deadline
        time.sleep(0.02)
    asked = time.monotonic()
    worker.terminate()
    output, _ = worker.communicate(timeout=10)
    assert time.monotonic() - asked < 3
    assert worker.returncode == 0
    assert sql.execute("SELECT state, failures FROM jobs").fetchone() == ("queued", 0)
    entries = [json.loads(line) for line in output.splitlines()]
    assert [e["event"] for e in entries] == ["worker_started", "job_claimed", "job_ended", "worker_stopped"]
    assert entries[2]["outcome"] == "handed_back"

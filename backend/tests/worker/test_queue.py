from __future__ import annotations

import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import timedelta

import psycopg
import pytest

from codecity.engine.model import AnalysisError
from codecity.worker.errors import LeaseLost, network_error
from codecity.worker.queue import NewCity, Retention, RetryPolicy

CITY = NewCity("a" * 40, "0.1.0", b"gz", 9, 3, 2, 100, 200)
TOO_LARGE = AnalysisError("repo_too_large", "Too large.")


def enqueue(sql: psycopg.Connection, name: str = "r"):
    row = sql.execute("INSERT INTO jobs (owner, name) VALUES ('o', %s) RETURNING id", [name]).fetchone()
    assert row
    return row[0]


def job(sql: psycopg.Connection, *columns: str):
    row = sql.execute(f"SELECT {', '.join(columns)} FROM jobs").fetchone()
    assert row
    return row


def events(sql: psycopg.Connection) -> list[str]:
    return [row[0] for row in sql.execute("SELECT type FROM job_events ORDER BY id").fetchall()]


def expire(sql: psycopg.Connection) -> None:
    sql.execute("UPDATE jobs SET lease_until = now() - interval '1 second' WHERE state = 'running'")


def test_concurrent_claimers_never_share_a_job(sql, make_queue) -> None:
    for i in range(200):
        enqueue(sql, f"r{i}")
    start = threading.Barrier(16)

    def drain(worker: int) -> list:
        queue, claimed = make_queue(f"w{worker}"), []
        start.wait()
        while claim := queue.claim():
            claimed.append(claim.job_id)
        return claimed

    with ThreadPoolExecutor(16) as executor:
        claimed = [job_id for batch in executor.map(drain, range(16)) for job_id in batch]
    assert len(claimed) == 200
    assert max(Counter(claimed).values()) == 1


def test_a_second_active_job_for_a_repo_is_impossible(sql) -> None:
    enqueue(sql, "r")
    with pytest.raises(psycopg.errors.UniqueViolation):
        enqueue(sql, "R")


def test_jobs_are_taken_in_order_and_only_when_due(sql, make_queue) -> None:
    first = enqueue(sql, "a")
    enqueue(sql, "b")
    sql.execute("UPDATE jobs SET run_at = now() + interval '1 hour' WHERE name = 'b'")
    queue = make_queue()
    claim = queue.claim()
    assert claim is not None
    assert claim.job_id == first
    assert queue.claim() is None


def test_a_client_with_many_jobs_does_not_hold_up_the_others(sql, make_queue) -> None:
    waiting = [("a1", 0, 9), ("a2", 1, 9), ("a3", 2, 9), ("b1", 0, 1), ("c1", 0, 0)]
    for name, earlier, minutes in waiting:
        enqueue(sql, name)
        sql.execute(
            "UPDATE jobs SET earlier = %s, run_at = now() - %s WHERE name = %s",
            [earlier, timedelta(minutes=minutes), name],
        )
    queue = make_queue()
    assert [queue.claim().repo.name for _ in waiting] == ["a1", "b1", "c1", "a2", "a3"]


def test_a_reaped_job_is_retried_and_the_old_claim_can_change_nothing(sql, make_queue) -> None:
    enqueue(sql)
    stalled, healthy = make_queue("stalled"), make_queue("healthy")
    old = stalled.claim()
    stalled.add_chunk(old, "skeleton", None, b"old")
    assert healthy.reap() == []  # the lease still holds
    expire(sql)
    assert healthy.reap() == [old.job_id]
    new = healthy.claim()
    assert (new.job_id, new.attempt) == (old.job_id, 2)
    healthy.add_chunk(new, "skeleton", None, b"new")
    before = sql.execute("SELECT j::text FROM jobs j").fetchone()

    for write in (
        lambda: stalled.progress(old, "parse", 0.9, "late"),
        lambda: stalled.add_chunk(old, "district", 0, b"late"),
        lambda: stalled.finish(old, CITY),
        lambda: stalled.finish_from_cache(old, CITY.sha, CITY.engine),
        lambda: stalled.fail(old, TOO_LARGE),
        lambda: stalled.release(old),
        lambda: stalled.extend_lease(sql, old),
    ):
        with pytest.raises(LeaseLost):
            write()

    assert sql.execute("SELECT j::text FROM jobs j").fetchone() == before
    assert sql.execute("SELECT seq, data FROM chunks").fetchall() == [(1, b"new")]
    assert sql.execute("SELECT count(*) FROM cities").fetchone() == (0,)
    healthy.finish(new, CITY)
    assert job(sql, "state", "attempt", "failures") == ("succeeded", 2, 1)


def test_a_retry_voids_the_chunks_of_the_attempt_before(sql, make_queue) -> None:
    enqueue(sql)
    queue = make_queue()
    claim = queue.claim()
    queue.progress(claim, "parse", 0.5, "")
    queue.add_chunk(claim, "skeleton", None, b"1")
    queue.add_chunk(claim, "district", 0, b"2")
    assert queue.fail(claim, network_error())
    assert events(sql) == ["progress", "chunk", "chunk", "progress"]
    queue.claim()
    assert events(sql) == ["progress", "progress", "retry"]
    assert sql.execute("SELECT id, data FROM job_events WHERE type = 'retry'").fetchone() == (
        5,
        {"attempt": 2},
    )
    assert sql.execute("SELECT count(*) FROM chunks").fetchone() == (0,)


def test_retries_end_after_the_limit(sql, make_queue) -> None:
    enqueue(sql)
    queue = make_queue(max_failures=3)
    outcomes = [queue.fail(queue.claim(), network_error()) for _ in range(3)]
    assert outcomes == [True, True, False]
    assert job(sql, "state", "attempt", "error_code") == ("failed", 3, "internal")
    assert queue.claim() is None
    assert events(sql)[-1] == "failed"


def test_a_job_that_keeps_killing_its_worker_is_given_up(sql, make_queue) -> None:
    enqueue(sql)
    queue = make_queue(max_failures=2)
    for _ in range(2):
        assert queue.claim() is not None
        expire(sql)
        queue.reap()
    assert job(sql, "state", "error_code") == ("failed", "internal")


def test_errors_that_cannot_change_are_not_retried(sql, make_queue) -> None:
    enqueue(sql)
    queue = make_queue()
    assert not queue.fail(queue.claim(), TOO_LARGE)
    row = sql.execute("SELECT data FROM job_events WHERE type = 'failed'").fetchone()
    assert row == ({"code": "repo_too_large", "message": "Too large."},)


def test_failing_puts_the_job_off(sql, make_queue) -> None:
    enqueue(sql)
    queue = make_queue(backoff=100)
    queue.fail(queue.claim(), network_error())
    (delay,) = job(sql, "extract(epoch FROM run_at - now())")
    assert 45 < delay <= 100
    assert queue.claim() is None


def test_backoff_doubles_has_jitter_and_a_ceiling() -> None:
    policy = RetryPolicy(max_failures=9, backoff_seconds=5)
    for failures, ceiling in ((1, 5), (2, 10), (3, 20), (4, 40), (20, 300)):
        delays = [policy.delay(failures) for _ in range(200)]
        assert ceiling / 2 <= min(delays) < max(delays) <= ceiling
        assert len(set(delays)) > 100


def test_handing_back_costs_no_retry(sql, make_queue) -> None:
    enqueue(sql)
    queue = make_queue(max_failures=1, backoff=100)
    for attempt in (1, 2, 3):
        claim = queue.claim()
        assert claim.attempt == attempt
        queue.release(claim)
    assert job(sql, "state", "failures") == ("queued", 0)


def test_progress_never_goes_back_across_attempts(sql, make_queue) -> None:
    enqueue(sql)
    queue = make_queue(backoff=0)
    claim = queue.claim()
    queue.progress(claim, "parse", 0.75, "")
    assert queue.fail(claim, network_error())
    assert job(sql, "stage", "progress") == ("queued", 0.75)
    claim = queue.claim()
    assert job(sql, "stage", "progress") == ("clone", 0.75)
    queue.progress(claim, "clone", 0.125, "")
    queue.progress(claim, "parse", 0.875, "")
    rows = sql.execute("SELECT data -> 'progress' FROM job_events WHERE type = 'progress' ORDER BY id")
    assert [row[0] for row in rows] == [0.75, 0.75, 0.75, 0.875]


def test_the_city_and_the_end_of_the_job_appear_together(sql, make_queue) -> None:
    enqueue(sql)
    queue = make_queue()
    claim = queue.claim()
    broken = NewCity("not a sha", "0.1.0", b"", 0, 0, 1, 0, 0)
    with pytest.raises(psycopg.errors.CheckViolation):
        queue.finish(claim, broken)
    assert job(sql, "state") == ("running",)
    assert sql.execute("SELECT count(*) FROM cities").fetchone() == (0,)
    queue.finish(claim, CITY)
    row = sql.execute("SELECT data -> 'city' FROM job_events WHERE type = 'done'").fetchone()
    assert row[0]["sha"] == CITY.sha
    assert job(sql, "state", "progress", "city_id IS NOT NULL") == ("succeeded", 1.0, True)


def test_cache_is_by_repo_commit_and_engine(sql, make_queue) -> None:
    queue = make_queue()
    enqueue(sql, "r")
    queue.finish(queue.claim(), CITY)
    enqueue(sql, "R")
    claim = queue.claim()
    assert not queue.finish_from_cache(claim, "b" * 40, CITY.engine)
    assert not queue.finish_from_cache(claim, CITY.sha, "0.2.0")
    assert queue.finish_from_cache(claim, CITY.sha, CITY.engine)
    assert sql.execute("SELECT count(*) FROM cities").fetchone() == (1,)


def test_heartbeats_hold_off_the_reaper(sql, make_queue) -> None:
    enqueue(sql)
    queue = make_queue(lease=0.3)
    claim = queue.claim()
    for _ in range(4):
        time.sleep(0.15)
        queue.extend_lease(sql, claim)
        assert queue.reap() == []
    time.sleep(0.4)
    assert queue.reap() == [claim.job_id]


KEEP = Retention(
    chunks=timedelta(hours=1), jobs=timedelta(days=7), superseded_cities=timedelta(days=30),
    chunk_bytes=1 << 30, city_bytes=1 << 30,
)  # fmt: skip


def test_storage_has_a_limit(sql, make_queue) -> None:
    """The least recently seen goes first, but nothing that a browser may be about to fetch."""
    queue = make_queue()
    for minutes, name in enumerate("abcd"):
        enqueue(sql, name)
        claim = queue.claim()
        queue.progress(claim, "parse", 0.5, "")
        queue.add_chunk(claim, "skeleton", None, b"x" * 100)
        queue.finish(claim, replace(CITY, gzipped=b"x" * 100))
        age = timedelta(minutes=5 + 10 * minutes)
        sql.execute("UPDATE jobs SET finished_at = now() - %s WHERE id = %s", [age, claim.job_id])
        sql.execute("UPDATE cities SET head_seen_at = now() - %s WHERE name = %s", [age, name])
    enqueue(sql, "running")
    queue.add_chunk(queue.claim(), "skeleton", None, b"x" * 1000)

    def left(table: str) -> str:
        return "".join(name for (name,) in sql.execute(f"SELECT name FROM {table} ORDER BY name"))

    with_chunks = "jobs WHERE id IN (SELECT job_id FROM chunks)"
    assert queue.clean(replace(KEEP, chunk_bytes=300, city_bytes=250)) == {
        "chunks": 1, "events": 2, "jobs": 0, "cities": 2, "rate_limits": 0,
    }  # fmt: skip
    assert (left("cities"), left(with_chunks)) == ("ab", "abcrunning")
    queue.clean(replace(KEEP, chunk_bytes=0, city_bytes=0))
    assert (left("cities"), left(with_chunks)) == ("a", "arunning")
    kinds = sql.execute("SELECT type FROM job_events e JOIN jobs j ON j.id = job_id WHERE name = 'd'")
    assert kinds.fetchall() == [("done",)]  # how it ended can still be read
    assert sql.execute("SELECT count(*) FROM jobs").fetchone() == (5,)


def test_retention(sql, make_queue) -> None:
    queue = make_queue()
    for name, sha, age in (("fresh", "a", "1 minute"), ("hours", "b", "2 hours"), ("old", "c", "8 days")):
        enqueue(sql, name)
        claim = queue.claim()
        queue.add_chunk(claim, "skeleton", None, b"x")
        queue.finish(claim, NewCity(sha * 40, "0.1.0", b"gz", 9, 3, 2, 100, 200))
        sql.execute(f"UPDATE jobs SET finished_at = now() - interval '{age}' WHERE id = %s", [claim.job_id])
    enqueue(sql, "old")
    queue.finish(queue.claim(), NewCity("d" * 40, "0.1.0", b"gz", 9, 3, 2, 100, 200))
    sql.execute("UPDATE cities SET head_seen_at = now() - interval '40 days' WHERE sha < %s", ["d"])
    sql.execute(
        "INSERT INTO rate_limits VALUES ('a', now() - interval '2 days'), ('b', now() - interval '1 h')"
    )

    removed = queue.clean(KEEP)

    # Superseded city "c" goes; "a" and "b" are as old but the only ones of their repositories.
    assert removed == {"chunks": 2, "events": 2, "jobs": 1, "cities": 1, "rate_limits": 1}
    assert [r[0] for r in sql.execute("SELECT name FROM jobs ORDER BY name").fetchall()] == [
        "fresh",
        "hours",
        "old",
    ]
    assert [r[0][0] for r in sql.execute("SELECT sha FROM cities ORDER BY sha").fetchall()] == ["a", "b", "d"]

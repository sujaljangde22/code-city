from __future__ import annotations

import uuid
from itertools import pairwise

import httpx
import psycopg
import pytest

from server.live import Live, Sse, read_events, serve, wait_for


def add_job(sql: psycopg.Connection) -> uuid.UUID:
    row = sql.execute("INSERT INTO jobs (owner, name) VALUES ('o', 'r') RETURNING id").fetchone()
    assert row is not None
    return row[0]


def emit(sql: psycopg.Connection, job: uuid.UUID, kind: str, data: str = "{}") -> None:
    sql.execute("SELECT append_event(%s, %s, %s::jsonb)", [job, kind, data])


def finish(sql: psycopg.Connection, job: uuid.UUID) -> None:
    with sql.transaction():
        sql.execute("UPDATE jobs SET state = 'succeeded', finished_at = now() WHERE id = %s", [job])
        emit(sql, job, "done")


def follow(live: Live, job: uuid.UUID, last: int | None = None, take: int | None = None) -> list[Sse]:
    headers = {} if last is None else {"Last-Event-ID": str(last)}
    received: list[Sse] = []
    with live.http.stream("GET", f"/api/jobs/{job}/events", headers=headers) as response:
        assert response.status_code == 200
        assert response.headers["Content-Type"].startswith("text/event-stream")
        for event in read_events(response.iter_lines()):
            received.append(event)
            if len(received) == take:
                break
    return received


def test_replays_then_follows_then_ends(database: str, sql: psycopg.Connection) -> None:
    job = add_job(sql)
    for i in range(500):  # more than one batch
        emit(sql, job, "progress", f'{{"n": {i}}}')
    with serve(database) as live, live.http.stream("GET", f"/api/jobs/{job}/events") as response:
        assert response.headers["X-Accel-Buffering"] == "no"
        events = read_events(response.iter_lines())
        replayed = [next(events) for _ in range(500)]
        emit(sql, job, "progress", '{"n": 500}')
        assert next(events) == Sse(501, "progress", {"n": 500})
        finish(sql, job)
        assert next(events).type == "done"
        assert list(events) == []  # the server closed the stream
    assert [e.id for e in replayed] == list(range(1, 501))
    assert [e.data["n"] for e in replayed] == list(range(500))


def test_every_cut_resumes_without_gap_or_duplicate(database: str, sql: psycopg.Connection) -> None:
    job = add_job(sql)
    for _ in range(6):
        emit(sql, job, "progress")
    emit(sql, job, "retry", '{"attempt": 2}')
    for _ in range(3):
        emit(sql, job, "chunk")
    finish(sql, job)
    with serve(database) as live:
        for cut in range(1, 11):
            first = follow(live, job, take=cut)
            rest = follow(live, job, last=first[-1].id)
            assert [e.id for e in first + rest] == list(range(1, 12))
        done = live.http.get(f"/api/jobs/{job}/events", headers={"Last-Event-ID": "11"})
    assert done.status_code == 204  # an EventSource stops reconnecting


def test_events_written_while_nobody_listens_are_not_lost(database: str, sql: psycopg.Connection) -> None:
    """The LISTEN connection breaks, an event is written, and the open stream still gets it."""
    job = add_job(sql)
    emit(sql, job, "progress")
    with serve(database) as live, live.http.stream("GET", f"/api/jobs/{job}/events") as response:
        events = read_events(response.iter_lines())
        assert next(events).id == 1
        killed = sql.execute(
            "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity"
            " WHERE application_name = 'codecity-api-listen' AND datname = current_database()"
        ).fetchone()
        assert killed == (1,)
        emit(sql, job, "progress")
        assert next(events).id == 2


def test_a_malformed_notification_does_not_end_live_updates(database: str, sql: psycopg.Connection) -> None:
    """Postgres lets every role notify every channel."""
    job = add_job(sql)
    with (
        serve(database, ping_seconds=60) as live,
        live.http.stream("GET", f"/api/jobs/{job}/events") as response,
    ):
        events = read_events(response.iter_lines())
        emit(sql, job, "progress")
        assert next(events).id == 1
        sql.execute("SELECT pg_notify('codecity_events', 'not a uuid')")
        finish(sql, job)
        assert next(events).id == 2  # without waiting for the ping


def test_one_listener_serves_many_streams(database: str, sql: psycopg.Connection) -> None:
    job = add_job(sql)
    with serve(database, max_streams_per_client=50) as live:
        streams = [
            live.http.send(live.http.build_request("GET", f"/api/jobs/{job}/events"), stream=True)
            for _ in range(20)
        ]
        wait_for(lambda: live.hub.streams == 20)
        listeners = sql.execute(
            "SELECT count(*) FROM pg_stat_activity"
            " WHERE application_name = 'codecity-api-listen' AND datname = current_database()"
        ).fetchone()
        assert listeners == (1,)
        emit(sql, job, "progress")
        assert {next(read_events(stream.iter_lines())).id for stream in streams} == {1}
        for stream in streams:
            stream.close()
        wait_for(lambda: live.hub.streams == 0)


def test_streams_are_capped_per_client_and_freed_on_disconnect(
    database: str, sql: psycopg.Connection
) -> None:
    job = add_job(sql)
    path = f"/api/jobs/{job}/events"
    with serve(database, max_streams_per_client=2, trusted_proxy_hops=1) as live:

        def connect(address: str) -> httpx.Response:
            request = live.http.build_request("GET", path, headers={"X-Forwarded-For": address})
            return live.http.send(request, stream=True)

        first, second = connect("203.0.113.1"), connect("203.0.113.1")
        refused = connect("203.0.113.1")
        assert (refused.status_code, refused.headers["Retry-After"]) == (429, "30")
        assert connect("203.0.113.2").status_code == 200
        first.close()  # nothing is being sent, so only the disconnect can end the stream
        wait_for(lambda: live.hub.streams == 2)
        assert connect("203.0.113.1").status_code == 200
        second.close()


def test_pings_keep_an_idle_stream_open(database: str, sql: psycopg.Connection) -> None:
    job = add_job(sql)
    with (
        serve(database, ping_seconds=0.05) as live,
        live.http.stream("GET", f"/api/jobs/{job}/events") as response,
    ):
        lines = [line for line, _ in zip(response.iter_lines(), range(8), strict=False)]
    assert lines.count(": ping") >= 2


@pytest.mark.parametrize("header", ["-1", "x", "99999999999"])
def test_a_malformed_last_event_id_is_refused(database: str, sql: psycopg.Connection, header: str) -> None:
    job = add_job(sql)
    with serve(database) as live:
        response = live.http.get(f"/api/jobs/{job}/events", headers={"Last-Event-ID": header})
    assert (response.status_code, response.json()["error"]["code"]) == (400, "bad_request")


def test_ids_become_visible_in_order(database: str, sql: psycopg.Connection) -> None:
    """A second writer must wait for the first to commit, or a reader could skip an id."""
    job = add_job(sql)
    with psycopg.connect(database) as slow, psycopg.connect(database, autocommit=True) as fast:
        slow.execute("SELECT append_event(%s, 'progress', '{}')", [job])
        fast.execute("SET lock_timeout = '50ms'")
        with pytest.raises(psycopg.errors.LockNotAvailable):
            fast.execute("SELECT append_event(%s, 'progress', '{}')", [job])
        slow.commit()
        fast.execute("SELECT append_event(%s, 'progress', '{}')", [job])
    ids = [row[0] for row in sql.execute("SELECT id FROM job_events ORDER BY id").fetchall()]
    assert all(b - a == 1 for a, b in pairwise(ids))
    assert len(ids) == 2

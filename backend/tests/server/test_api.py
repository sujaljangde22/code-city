from __future__ import annotations

import gzip
import random
import tracemalloc
import uuid
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor

import httpx
import psycopg
import pytest

from server.live import serve

FLASK = {"url": "https://github.com/pallets/flask"}
SHA = "a" * 40


@pytest.fixture
def api(database: str) -> Iterator[httpx.Client]:
    with serve(database) as live:
        yield live.http


def submit_all(clients: list[httpx.Client], urls: list[str]) -> list[httpx.Response]:
    """All at once, spread over the clients."""
    with ThreadPoolExecutor(20) as executor:
        calls = [
            executor.submit(clients[i % len(clients)].post, "/api/jobs", json={"url": url})
            for i, url in enumerate(urls)
        ]
        return [call.result() for call in calls]


def add_city(sql: psycopg.Connection, sha: str = SHA, engine: str = "0.1.0", seen: str = "now()") -> None:
    sql.execute(
        "INSERT INTO cities (owner, name, sha, engine, artifact, raw_bytes, files, commits, first_commit,"
        f" last_commit, head_seen_at) VALUES ('Pallets', 'Flask', %s, %s, %s, 4, 3, 2, 10, 20, {seen})",
        [sha, engine, gzip.compress(f"{sha[:1]}-{engine}".encode())],
    )


def test_submitting_queues_a_job(api: httpx.Client) -> None:
    response = api.post("/api/jobs", json=FLASK)
    assert response.status_code == 202
    job = response.json()["job"]
    assert job == {
        "id": job["id"], "repo": {"owner": "pallets", "name": "flask"}, "state": "queued", "stage": "queued",
        "progress": 0.0, "attempt": 0, "error": None, "city": None,
    }  # fmt: skip
    assert api.get(f"/api/jobs/{job['id']}").json() == {"job": job}


def test_simultaneous_submissions_join_one_job(api: httpx.Client, sql: psycopg.Connection) -> None:
    responses = submit_all([api], ["pallets/flask", "https://github.com/Pallets/Flask.git"] * 10)
    assert len({response.json()["job"]["id"] for response in responses}) == 1
    assert sql.execute("SELECT count(*) FROM jobs").fetchone() == (1,)


@pytest.mark.parametrize(
    "body",
    [{"url": "https://evil.example/o/r"}, {"url": 7}, {}, [], "x", {"url": "o/r\n"}, {"url": "x" * 2000}],
)
def test_invalid_urls(api: httpx.Client, sql: psycopg.Connection, body: object) -> None:
    response = api.post("/api/jobs", json=body)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_url"
    assert sql.execute("SELECT count(*) FROM jobs").fetchone() == (0,)


def test_a_form_on_another_site_cannot_submit(api: httpx.Client) -> None:
    """Browsers send text/plain across origins without asking first; JSON they do not."""
    body = '{"url": "o/r"}'
    assert api.post("/api/jobs", content=body, headers={"Content-Type": "text/plain"}).status_code == 400
    preflight = {"Origin": "https://evil.example", "Access-Control-Request-Method": "POST"}
    assert "access-control-allow-origin" not in api.options("/api/jobs", headers=preflight).headers


def test_cors_allows_only_configured_origins(database: str) -> None:
    with serve(database, cors_origins="https://city.example") as live:
        ours = live.http.get("/api/cities", headers={"Origin": "https://city.example"})
        theirs = live.http.get("/api/cities", headers={"Origin": "https://evil.example"})
    assert ours.headers["access-control-allow-origin"] == "https://city.example"
    assert "access-control-allow-origin" not in theirs.headers
    with pytest.raises(ValueError, match="exact"), serve(database, cors_origins="*"):
        pass


@pytest.mark.parametrize("chunked", [False, True])
def test_body_limit(api: httpx.Client, chunked: bool) -> None:
    body = b'{"url": "' + b"x" * 10_000 + b'"}'
    content = iter([body[:5000], body[5000:]]) if chunked else body
    response = api.post("/api/jobs", content=content, headers={"Content-Type": "application/json"})
    assert response.status_code == 413
    assert response.json()["error"]["code"] == "body_too_large"


def test_rate_limit_per_client(database: str, sql: psycopg.Connection) -> None:
    with serve(database, submit_burst=2, submit_per_hour=60, trusted_proxy_hops=1) as live:

        def submit(name: str, address: str = "203.0.113.1") -> httpx.Response:
            return live.http.post(
                "/api/jobs", json={"url": f"o/{name}"}, headers={"X-Forwarded-For": address}
            )

        assert [submit("a").status_code, submit("b").status_code] == [202, 202]
        refused = submit("c")
        assert refused.status_code == 429
        assert refused.json()["error"]["code"] == "rate_limited"
        assert 55 <= int(refused.headers["Retry-After"]) <= 60
        assert submit("a").status_code == 202  # joining costs nothing
        assert submit("c", "203.0.113.2").status_code == 202  # another client
        sql.execute("UPDATE rate_limits SET tat = tat - interval '60 seconds'")
        assert [submit("d").status_code, submit("e").status_code] == [202, 429]
    stored = sql.execute("SELECT client FROM rate_limits").fetchall()
    assert all(len(client) == 16 and b"203" not in client for (client,) in stored)


def test_rate_limit_holds_across_processes(database: str) -> None:
    with serve(database, submit_burst=5) as one, serve(database, submit_burst=5) as two:
        responses = submit_all([one.http, two.http], [f"o/r{i}" for i in range(20)])
    assert sorted(r.status_code for r in responses) == [202] * 5 + [429] * 15


def test_the_queue_has_a_cap_and_refusals_are_not_charged(database: str, sql: psycopg.Connection) -> None:
    with serve(database, max_queued_jobs=3, submit_per_hour=30) as live:
        responses = submit_all([live.http], [f"o/r{i}" for i in range(10)])
    assert sorted(r.status_code for r in responses) == [202] * 3 + [429] * 7
    charged = sql.execute("SELECT extract(epoch FROM max(tat) - now()) FROM rate_limits").fetchone()
    assert charged is not None
    assert charged[0] <= 3 * 3600 / 30


def test_not_found(api: httpx.Client) -> None:
    unknown = uuid.uuid4()
    for path in (
        f"/api/jobs/{unknown}", f"/api/jobs/{unknown}/events", f"/api/jobs/{unknown}/chunks/0", "/api/jobs/1",
        f"/api/jobs/{unknown}/chunks/99999999999999", "/api/cities/o/r", f"/api/cities/o/r/{SHA}.bin",
        "/api/cities/o/r/HEAD.bin", "/api/cities/o/..%2f..", "/docs", "/openapi.json", "/nope",
    ):  # fmt: skip
        response = api.get(path)
        assert (response.status_code, response.json()["error"]["code"]) == (404, "not_found"), path


def test_cities(api: httpx.Client, sql: psycopg.Connection) -> None:
    add_city(sql, "b" * 40, seen="now() - interval '1 day'")
    add_city(sql)
    summary = api.get("/api/cities/pallets/flask").json()
    assert summary | {"analysedAt": 0} == {
        "owner": "Pallets", "name": "Flask", "sha": SHA, "engine": "0.1.0",
        "url": f"/api/cities/Pallets/Flask/{SHA}.bin?engine=0.1.0",
        "bytes": 4, "files": 3, "commits": 2, "firstCommit": 10, "lastCommit": 20, "analysedAt": 0,
    }  # fmt: skip
    assert api.get("/api/cities").json() == {"cities": [summary]}

    response = api.get(summary["url"])
    assert response.content == b"a-0.1.0"
    assert response.headers["Content-Encoding"] == "gzip"
    assert response.headers["Content-Type"] == "application/octet-stream"
    assert response.headers["Cache-Control"] == "public, max-age=31536000, immutable"
    unchanged = api.get(summary["url"], headers={"If-None-Match": response.headers["ETag"]})
    assert (unchanged.status_code, unchanged.content) == (304, b"")
    for tags in (f'"x", W/{response.headers["ETag"]}', "*"):  # as a proxy that compresses may send it
        assert api.get(summary["url"], headers={"If-None-Match": tags}).status_code == 304
    assert api.get(summary["url"], headers={"If-None-Match": '"x"'}).status_code == 200


def test_a_large_city_is_never_in_memory_as_a_whole(database: str, sql: psycopg.Connection) -> None:
    """Else a few slow downloads of one large city would take the API down for everybody."""
    large = random.Random(1).randbytes(20_000_000)
    add_city(sql)
    sql.execute("UPDATE cities SET artifact = %b", [large])
    with serve(database) as live:
        path = f"/api/cities/pallets/flask/{SHA}.bin?engine=0.1.0"
        tracemalloc.start()
        try:
            with live.http.stream("GET", path) as response:
                assert int(response.headers["Content-Length"]) == len(large)
                assert sum(map(len, response.iter_raw())) == len(large)
            assert tracemalloc.get_traced_memory()[1] < 5_000_000
        finally:
            tracemalloc.stop()
        with live.http.stream("GET", path) as response:
            assert b"".join(response.iter_raw()) == large


def test_a_city_that_vanishes_during_the_download_is_not_taken_for_complete(
    database: str, sql: psycopg.Connection
) -> None:
    add_city(sql)
    sql.execute("UPDATE cities SET artifact = %b", [random.Random(1).randbytes(20_000_000)])
    with (
        serve(database) as live,
        live.http.stream("GET", f"/api/cities/pallets/flask/{SHA}.bin?engine=0.1.0") as response,
        pytest.raises(httpx.RemoteProtocolError),
    ):
        sql.execute("DELETE FROM cities")
        for _ in response.iter_raw():
            pass


@pytest.mark.parametrize("engine", ["%00", "x" * 41, "%ED%A0%80", "'"])
def test_an_impossible_engine_version_is_refused(api: httpx.Client, engine: str) -> None:
    response = api.get(f"/api/cities/pallets/flask/{SHA}.bin?engine={engine}")
    assert (response.status_code, response.json()["error"]["code"]) == (400, "bad_request")


def test_a_new_engine_gets_a_new_url(api: httpx.Client, sql: psycopg.Connection) -> None:
    add_city(sql, engine="0.1.0")
    old = api.get("/api/cities/pallets/flask").json()["url"]
    add_city(sql, engine="0.2.0")
    new = api.get("/api/cities/pallets/flask").json()["url"]
    assert (api.get(old).content, api.get(new).content) == (b"a-0.1.0", b"a-0.2.0")
    unpinned = api.get(f"/api/cities/pallets/flask/{SHA}.bin")
    assert unpinned.content == b"a-0.2.0"
    assert "immutable" not in unpinned.headers["Cache-Control"]


def test_security_headers_are_on_every_answer(api: httpx.Client) -> None:
    for response in (api.get("/api/cities"), api.get("/nope"), api.post("/api/jobs", content=b"x" * 9999)):
        assert response.headers["Content-Security-Policy"] == "default-src 'none'; frame-ancestors 'none'"
        assert response.headers["X-Content-Type-Options"] == "nosniff"
        assert "server" not in response.headers


def test_health_follows_the_database(database: str, caplog: pytest.LogCaptureFixture) -> None:
    with serve(database) as live:
        assert live.http.get("/healthz").status_code == 200
    with serve("postgresql://nobody@127.0.0.1:1/none") as live:
        response = live.http.get("/healthz")
    assert (response.status_code, response.json()["error"]["code"]) == (503, "unavailable")
    assert any(r.getMessage() == "database_unavailable" and r.exc_info for r in caplog.records)


def test_unexpected_errors_are_clean(api: httpx.Client, sql: psycopg.Connection) -> None:
    sql.execute("ALTER TABLE cities RENAME TO cities_gone")
    try:
        response = api.get("/api/cities")
    finally:
        sql.execute("ALTER TABLE cities_gone RENAME TO cities")
    assert response.status_code == 500
    assert response.json() == {"error": {"code": "internal", "message": "Something went wrong on our side."}}
    assert response.headers["X-Content-Type-Options"] == "nosniff"

"""In which order the jobs of several clients are taken, from the submission to the claim."""

from __future__ import annotations

from datetime import timedelta

import pytest
from server.live import serve

from codecity.server.db import TURN

OFFICE, STRANGER = "203.0.113.1", "198.51.100.7"


@pytest.fixture
def service(database: str, sql, make_queue):
    """Submissions through the API, claims by the real queue, and a clock that can be moved."""

    class Service:
        def __init__(self, live) -> None:
            self._live = live
            self._queue = make_queue()

        def submit(self, name: str, address: str = OFFICE):
            headers = {"X-Forwarded-For": address}
            return self._live.http.post("/api/jobs", json={"url": f"o/{name}"}, headers=headers)

        def take(self) -> str | None:
            """The repository whose job is taken next. The job ends at once."""
            if (claim := self._queue.claim()) is None:
                return None
            sql.execute(
                "UPDATE jobs SET state = 'succeeded', lease_until = NULL, finished_at = now() WHERE id = %s",
                [claim.job_id],
            )
            return claim.repo.name

        def pass_time(self, **duration: float) -> None:
            past = timedelta(**duration)
            sql.execute("UPDATE jobs SET run_at = run_at - %s", [past])
            sql.execute("UPDATE rate_limits SET tat = tat - %s, busy_until = busy_until - %s", [past, past])

    with serve(database, submit_burst=10, submit_per_hour=30, trusted_proxy_hops=1) as live:
        yield Service(live)


def test_a_newcomer_goes_before_the_second_job_of_a_busy_client(service) -> None:
    for i in range(10):
        assert service.submit(f"office{i}").status_code == 202
    assert service.take() == "office0"
    service.pass_time(minutes=9)
    service.submit("stranger", STRANGER)
    assert [service.take(), service.take()] == ["stranger", "office1"]


@pytest.mark.parametrize("pause", [0, 1, 2.5, 7, 10, 25])
def test_the_jobs_of_one_client_run_in_order(service, pause: float) -> None:
    """Also when it submits a few at once, waits until the limit has recovered, and goes on."""
    names = [f"r{i:02}" for i in range(16)]
    for i, name in enumerate(names):
        while service.submit(name).status_code == 429:
            service.pass_time(minutes=2)
        if i >= 6:
            service.pass_time(minutes=pause)
    assert [service.take() for _ in names] == names


def test_no_job_starves_however_many_others_keep_coming(service) -> None:
    """Every job of a busy client counts as at most 90 minutes younger than it is. Here a new
    client arrives before every single claim, and one job takes five minutes."""
    office = [f"office{i}" for i in range(10)]
    for name in office:
        service.submit(name)
    taken = []
    for i in range(60):
        assert service.submit(f"stranger{i}", f"198.51.100.{i}").status_code == 202
        taken.append(service.take())
        service.pass_time(minutes=5)
    assert [name for name in taken if name in office] == office
    assert taken.index("office9") * timedelta(minutes=5) <= 9 * TURN + len(office) * timedelta(minutes=5)


def test_a_shared_address_is_delayed_but_never_locked_out(service) -> None:
    """One person uses up the limit of an office and keeps trying. A colleague only has to wait
    until the time the answer names, because a refused submission is not counted."""
    for i in range(10):
        service.submit(f"greedy{i}")
    refused = [service.submit(f"more{i}") for i in range(50)]
    assert {response.status_code for response in refused} == {429}
    wait = int(refused[-1].headers["Retry-After"])
    assert wait <= 120
    assert service.submit("greedy9").status_code == 202  # what is already in the queue can be watched
    service.pass_time(seconds=wait)
    assert service.submit("colleague").status_code == 202
    assert "colleague" in [service.take() for _ in range(11)]  # and nobody else had to be done first

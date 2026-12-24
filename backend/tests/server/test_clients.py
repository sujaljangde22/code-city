from __future__ import annotations

import pytest
from starlette.requests import HTTPConnection

from codecity.server.clients import ClientIdentifier

KEY = "k" * 32


def connection(peer: str, *forwarded: str) -> HTTPConnection:
    headers = [(b"x-forwarded-for", value.encode()) for value in forwarded]
    return HTTPConnection({"type": "http", "client": (peer, 1), "headers": headers})


def test_forwarded_header_is_ignored_without_a_trusted_proxy() -> None:
    clients = ClientIdentifier(KEY, 0)
    assert clients.identify(connection("192.0.2.1", "198.51.100.7")) == clients.identify(
        connection("192.0.2.1")
    )


@pytest.mark.parametrize(
    ("hops", "forwarded"),
    [
        (1, ("203.0.113.9",)),
        (1, ("1.1.1.1, 203.0.113.9",)),  # the first entry was sent by the client
        (1, ("1.1.1.1", "203.0.113.9")),  # as two headers
        (2, ("1.1.1.1, 203.0.113.9, 10.0.0.1",)),
    ],
)
def test_counts_hops_from_the_right(hops: int, forwarded: tuple[str, ...]) -> None:
    clients = ClientIdentifier(KEY, hops)
    direct = ClientIdentifier(KEY, 0).identify(connection("203.0.113.9"))
    assert clients.identify(connection("10.0.0.2", *forwarded)) == direct


def test_a_short_chain_falls_back_to_the_peer() -> None:
    peer = ClientIdentifier(KEY, 0).identify(connection("10.0.0.2"))
    assert ClientIdentifier(KEY, 2).identify(connection("10.0.0.2", "1.1.1.1")) == peer
    assert ClientIdentifier(KEY, 1).identify(connection("10.0.0.2")) != b""


def test_ipv6_is_counted_per_64_and_mapped_ipv4_as_ipv4() -> None:
    identify = ClientIdentifier(KEY, 0).identify
    assert identify(connection("2001:db8:1:2::1")) == identify(connection("2001:db8:1:2:ffff::9"))
    assert identify(connection("2001:db8:1:2::1")) != identify(connection("2001:db8:1:3::1"))
    assert identify(connection("::ffff:192.0.2.1")) == identify(connection("192.0.2.1"))


def test_the_identity_is_a_keyed_hash() -> None:
    one = ClientIdentifier(KEY, 0).identify(connection("192.0.2.1"))
    other = ClientIdentifier("x" * 32, 0).identify(connection("192.0.2.1"))
    assert one != other
    assert b"192" not in one
    assert len(one) == 16

"""Who is asking, without remembering it: an address is only ever kept as a keyed hash."""

from __future__ import annotations

import hashlib
import hmac
import ipaddress

from starlette.requests import HTTPConnection


class ClientIdentifier:
    def __init__(self, key: str, trusted_proxy_hops: int) -> None:
        self._key = key.encode()
        self._hops = trusted_proxy_hops

    def identify(self, connection: HTTPConnection) -> bytes:
        network = _network(self._address(connection))
        return hmac.new(self._key, network.encode(), hashlib.sha256).digest()[:16]

    def _address(self, connection: HTTPConnection) -> str:
        """Each trusted proxy appends the address it saw, so only the last `hops` entries mean
        anything; whatever stands before them was written by the client."""
        peer = connection.client.host if connection.client else ""
        if self._hops == 0:
            return peer
        forwarded = ",".join(connection.headers.getlist("x-forwarded-for")).split(",")
        return forwarded[-self._hops].strip() if len(forwarded) >= self._hops else peer


def _network(address: str) -> str:
    """An IPv6 customer owns at least a /64, so counting single addresses would limit nobody."""
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return "unknown"
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped is None:
            return str(ipaddress.ip_network((int(ip), 64), strict=False))
        ip = ip.ipv4_mapped
    return str(ip)

"""The real application on a real socket: streaming and disconnects need both."""

from __future__ import annotations

import json
import socket
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any

import httpx

from codecity.server.__main__ import http_server
from codecity.server.app import create_app
from codecity.server.config import ApiSettings
from codecity.server.events import EventHub


@dataclass
class Live:
    http: httpx.Client
    hub: EventHub


def settings(database: str, **overrides: Any) -> ApiSettings:
    defaults = {"database_url": database, "client_hash_key": "k" * 32, "submit_burst": 100}
    return ApiSettings(**defaults | overrides)


@contextmanager
def serve(database: str, **overrides: Any) -> Iterator[Live]:
    app = create_app(settings(database, **overrides))
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
        server = http_server(app, host="127.0.0.1", port=port)
        thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        thread.start()
        wait_for(lambda: server.started)
        try:
            with httpx.Client(base_url=f"http://127.0.0.1:{port}", timeout=10) as client:
                yield Live(client, app.state.hub)
        finally:
            server.should_exit = True
            thread.join(10)


def wait_for(condition: Callable[[], object], seconds: float = 10) -> None:
    deadline = time.monotonic() + seconds
    while not condition():
        assert time.monotonic() < deadline, "timed out"
        time.sleep(0.01)


@dataclass(frozen=True)
class Sse:
    id: int
    type: str
    data: dict[str, Any]


def read_events(lines: Iterator[str]) -> Iterator[Sse]:
    fields: dict[str, str] = {}
    for line in lines:
        if line.startswith(":"):
            continue
        if line:
            name, _, value = line.partition(": ")
            fields[name] = value
        elif "id" in fields:
            yield Sse(int(fields["id"]), fields["event"], json.loads(fields["data"]))
            fields = {}

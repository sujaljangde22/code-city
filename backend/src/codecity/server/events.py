"""Server-sent events. The database is the source of truth: a notification only says "look
again", so a lost one delays an event until the next ping and never drops it."""

from __future__ import annotations

import asyncio
import logging
from collections import Counter, defaultdict
from collections.abc import Awaitable, Callable
from contextlib import suppress
from uuid import UUID

import anyio
import psycopg
from starlette.responses import Response
from starlette.types import Receive, Scope, Send

from codecity.server import logs
from codecity.server.db import EVENTS_CHANNEL
from codecity.server.store import TERMINAL_EVENTS, StoredEvent

_log = logging.getLogger("codecity.events")
_BATCH = 200
_SEND_TIMEOUT = 30.0
_RECONNECT_DELAY = 1.0

ReadEvents = Callable[[int, int], Awaitable[list[StoredEvent]]]


class TooManyStreams(Exception):
    pass


class Subscription:
    def __init__(self, hub: EventHub, job_id: UUID, client: bytes) -> None:
        self.wake = asyncio.Event()
        self.job_id = job_id
        self.client = client
        self._hub = hub

    def close(self) -> None:
        self._hub.discard(self)


class EventHub:
    """One LISTEN connection for the whole process, however many browsers are watching."""

    def __init__(self, conninfo: str, *, max_streams: int, max_per_client: int) -> None:
        self._conninfo = conninfo
        self._max_streams = max_streams
        self._max_per_client = max_per_client
        self._by_job: defaultdict[UUID, set[Subscription]] = defaultdict(set)
        self._per_client: Counter[bytes] = Counter()

    @property
    def streams(self) -> int:
        return self._per_client.total()

    def subscribe(self, job_id: UUID, client: bytes) -> Subscription:
        if self.streams >= self._max_streams or self._per_client[client] >= self._max_per_client:
            raise TooManyStreams
        subscription = Subscription(self, job_id, client)
        self._by_job[job_id].add(subscription)
        self._per_client[client] += 1
        return subscription

    def discard(self, subscription: Subscription) -> None:
        subscribers = self._by_job.get(subscription.job_id, set())
        if subscription not in subscribers:
            return
        subscribers.remove(subscription)
        if not subscribers:
            del self._by_job[subscription.job_id]
        self._per_client[subscription.client] -= 1
        if not self._per_client[subscription.client]:
            del self._per_client[subscription.client]

    async def run(self) -> None:
        while True:
            try:
                await self._listen()
            except Exception as exc:  # whatever it is, live updates have to come back
                logs.event(_log, "listener_lost", level=logging.WARNING, exc=exc)
            await asyncio.sleep(_RECONNECT_DELAY)

    async def _listen(self) -> None:
        connection = await psycopg.AsyncConnection.connect(self._conninfo, autocommit=True)
        async with connection:
            await connection.execute(f"LISTEN {EVENTS_CHANNEL}".encode())
            # Whatever was sent while nobody listened is found by reading the table again.
            for subscribers in self._by_job.values():
                _wake(subscribers)
            async for notification in connection.notifies():
                with suppress(ValueError):  # not from append_event: any role may notify any channel
                    _wake(self._by_job.get(UUID(notification.payload), set()))


def _wake(subscribers: set[Subscription]) -> None:
    for subscription in subscribers:
        subscription.wake.set()


class EventStream(Response):
    """Watches for the disconnect while it waits, so an idle stream ends when the browser leaves."""

    media_type = "text/event-stream"

    def __init__(self, read: ReadEvents, subscription: Subscription, *, after: int, ping: float) -> None:
        super().__init__(headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})
        del self.headers["content-length"]
        self._read = read
        self._subscription = subscription
        self._after = after
        self._ping = ping

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            async with anyio.create_task_group() as tasks:
                tasks.start_soon(self._until_disconnect, receive, tasks.cancel_scope)
                await self._stream(send)
                tasks.cancel_scope.cancel()
        finally:
            self._subscription.close()

    async def _until_disconnect(self, receive: Receive, scope: anyio.CancelScope) -> None:
        while (await receive())["type"] != "http.disconnect":
            pass
        scope.cancel()

    async def _stream(self, send: Send) -> None:
        await send({"type": "http.response.start", "status": self.status_code, "headers": self.raw_headers})
        await _write(send, "retry: 2000\n\n")
        wake = self._subscription.wake
        while True:
            wake.clear()  # before reading: an event that arrives during the read wakes us again
            events = await self._read(self._after, _BATCH)
            if events:
                await _write(send, "".join(map(_format, events)))
                self._after = events[-1].id
                if events[-1].type in TERMINAL_EVENTS:
                    await send({"type": "http.response.body", "body": b"", "more_body": False})
                    return
                continue
            try:
                async with asyncio.timeout(self._ping):
                    await wake.wait()
            except TimeoutError:
                await _write(send, ": ping\n\n")


def _format(event: StoredEvent) -> str:
    return f"id: {event.id}\nevent: {event.type}\ndata: {event.data}\n\n"


async def _write(send: Send, text: str) -> None:
    async with asyncio.timeout(_SEND_TIMEOUT):
        await send({"type": "http.response.body", "body": text.encode(), "more_body": True})

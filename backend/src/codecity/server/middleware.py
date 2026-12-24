"""ASGI middleware, written without BaseHTTPMiddleware because that one gets between a
stream and its disconnect."""

from __future__ import annotations

import json
import logging
import time

from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from codecity.server import logs

_log = logging.getLogger("codecity.api")

# The API only ever answers with data. The page's own policy is set by the web server.
_SECURITY_HEADERS = {
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
}


def error_body(code: str, message: str) -> dict[str, dict[str, str]]:
    return {"error": {"code": code, "message": message}}


async def _send_error(send: Send, status: int, code: str, message: str) -> None:
    body = json.dumps(error_body(code, message)).encode()
    headers = [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]
    await send({"type": "http.response.start", "status": status, "headers": headers})
    await send({"type": "http.response.body", "body": body})


class Boundary:
    """Outermost layer: security headers, one log line per request, and a clean 500."""

    def __init__(self, app: ASGIApp) -> None:
        self._app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self._app(scope, receive, send)
            return
        started, status = time.monotonic(), 0

        async def guarded_send(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
                headers = MutableHeaders(scope=message)
                for name, value in _SECURITY_HEADERS.items():
                    headers.setdefault(name, value)
                headers.setdefault("Cache-Control", "no-store")
            await send(message)

        failure: Exception | None = None
        try:
            await self._app(scope, receive, guarded_send)
        except Exception as exc:
            failure = exc
            if not status:
                await _send_error(guarded_send, 500, "internal", "Something went wrong on our side.")
        finally:
            # The route template, not the path: paths contain account names.
            route = getattr(scope.get("route"), "path", None)
            if failure or route != "/healthz":
                logs.event(
                    _log,
                    "request",
                    level=logging.ERROR if failure else logging.INFO,
                    exc=failure,
                    method=scope["method"],
                    route=route,
                    status=status,
                    ms=round((time.monotonic() - started) * 1000),
                )


class BodyLimit:
    """No request needs more than a URL. Reads the body up front and refuses a longer one,
    whether or not it admits its length."""

    def __init__(self, app: ASGIApp, limit: int) -> None:
        self._app = app
        self._limit = limit

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] in ("GET", "HEAD", "OPTIONS"):
            await self._app(scope, receive, send)
            return
        declared = Headers(scope=scope).get("content-length", "0")
        body, more = b"", not (declared.isdigit() and int(declared) > self._limit)
        too_long = not more
        while more and not too_long:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            body += message.get("body", b"")
            more = message.get("more_body", False)
            too_long = len(body) > self._limit
        if too_long:
            await _send_error(send, 413, "body_too_large", "The request is too large.")
            return
        replayed = False

        async def replay() -> Message:
            nonlocal replayed
            if replayed:
                return await receive()
            replayed = True
            return {"type": "http.request", "body": body, "more_body": False}

        await self._app(scope, replay, send)

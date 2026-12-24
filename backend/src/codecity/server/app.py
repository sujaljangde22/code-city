"""The HTTP API of docs/API.md."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import re
from collections.abc import AsyncIterator
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import FastAPI, Header, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse
from psycopg_pool import AsyncConnectionPool, PoolTimeout
from pydantic import BaseModel
from starlette.exceptions import HTTPException
from starlette.middleware.cors import CORSMiddleware

from codecity.server import logs
from codecity.server.clients import ClientIdentifier
from codecity.server.config import ApiSettings
from codecity.server.db import conninfo
from codecity.server.events import EventHub, EventStream, TooManyStreams
from codecity.server.middleware import BodyLimit, Boundary, error_body
from codecity.server.repo import InvalidRepoUrl, RepoRef, parse_repo
from codecity.server.store import Blob, Limited, Store, SubmitLimits

_log = logging.getLogger("codecity.api")
_IMMUTABLE = "public, max-age=31536000, immutable"
_SHA = re.compile(r"[0-9a-f]{40}")
_GALLERY_SIZE = 200


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str, headers: dict[str, str] | None = None) -> None:
        super().__init__(message)
        self.response = JSONResponse(error_body(code, message), status, headers)


def _not_found(what: str) -> ApiError:
    return ApiError(404, "not_found", f"No such {what}.")


class Submission(BaseModel):
    url: str


def create_app(settings: ApiSettings) -> FastAPI:
    url = settings.database_url.get_secret_value()
    pool = AsyncConnectionPool(
        conninfo(url, "codecity-api"), min_size=1, max_size=10, timeout=5, open=False, name="api",
        check=AsyncConnectionPool.check_connection,
    )  # fmt: skip
    limits = SubmitLimits(settings.submit_burst, settings.submit_per_hour, settings.max_queued_jobs)
    store = Store(pool, limits)
    clients = ClientIdentifier(settings.client_hash_key.get_secret_value(), settings.trusted_proxy_hops)
    hub = EventHub(
        conninfo(url, "codecity-api-listen"),
        max_streams=settings.max_streams,
        max_per_client=settings.max_streams_per_client,
    )

    @contextlib.asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        await pool.open()
        listener = asyncio.create_task(hub.run())
        try:
            yield
        finally:
            listener.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await listener
            await pool.close()

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.hub = hub
    app.add_middleware(BodyLimit, limit=settings.max_body_bytes)
    if settings.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=settings.cors_origins,
            allow_methods=["GET", "POST"],
            allow_headers=["Content-Type", "Last-Event-ID"],
            expose_headers=["Retry-After"],
        )
    app.add_middleware(Boundary)
    _add_error_handlers(app)

    @app.post("/api/jobs", status_code=202)
    async def submit(request: Request, submission: Submission) -> dict[str, Any]:
        try:
            repo = parse_repo(submission.url)
        except InvalidRepoUrl as exc:
            raise ApiError(400, "invalid_url", str(exc)) from exc
        try:
            return {"job": await store.submit(repo, clients.identify(request))}
        except Limited as exc:
            headers = {"Retry-After": str(exc.retry_after)}
            raise ApiError(429, "rate_limited", exc.message, headers) from exc

    @app.get("/api/jobs/{job_id}")
    async def job(job_id: UUID) -> dict[str, Any]:
        found = await store.job(job_id)
        if found is None:
            raise _not_found("job")
        return {"job": found}

    @app.get("/api/jobs/{job_id}/events")
    async def events(
        request: Request, job_id: UUID, last_event_id: Annotated[int, Header(ge=0, le=2**31 - 1)] = 0
    ) -> Response:
        state = await store.stream_state(job_id)
        if state is None:
            raise _not_found("job")
        if state.finished and last_event_id >= state.last_event_id:
            return Response(status_code=204)  # tells an EventSource to stop reconnecting
        try:
            subscription = hub.subscribe(job_id, clients.identify(request))
        except TooManyStreams as exc:
            raise ApiError(429, "rate_limited", "Too many open streams.", {"Retry-After": "30"}) from exc
        return EventStream(
            lambda after, limit: store.events_after(job_id, after, limit),
            subscription,
            after=last_event_id,
            ping=settings.ping_seconds,
        )

    @app.get("/api/jobs/{job_id}/chunks/{seq}")
    async def chunk(job_id: UUID, seq: int) -> Response:
        blob = await store.chunk(job_id, seq) if 0 <= seq < 2**31 else None
        if blob is None:
            raise _not_found("chunk")
        return _gzipped(blob, {"Cache-Control": "public, max-age=3600, immutable"})

    @app.get("/api/cities")
    async def cities() -> dict[str, Any]:
        return {"cities": await store.cities(_GALLERY_SIZE)}

    @app.get("/api/cities/{owner}/{name}")
    async def latest_city(owner: str, name: str) -> dict[str, Any]:
        found = await store.latest_city(_repo(owner, name))
        if found is None:
            raise _not_found("city")
        return dict(found)

    @app.get("/api/cities/{owner}/{name}/{sha}.bin")
    async def artifact(
        owner: str,
        name: str,
        sha: str,
        engine: Annotated[str | None, Query(pattern=r"^[0-9A-Za-z.+-]{1,40}$")] = None,
        if_none_match: Annotated[str | None, Header()] = None,
    ) -> Response:
        found = await store.artifact(_repo(owner, name), sha, engine) if _SHA.fullmatch(sha) else None
        if found is None:
            raise _not_found("city")
        # Only a URL that names the engine version can never change its content.
        caching = _IMMUTABLE if engine else "public, max-age=300"
        headers = {"Cache-Control": caching, "ETag": f'"{sha}-{found.engine}"'}
        if if_none_match and _matches(if_none_match, headers["ETag"]):
            return Response(status_code=304, headers=headers)
        return _gzipped(found.blob, headers)

    @app.get("/healthz")
    async def healthz() -> dict[str, str]:
        await store.ping()
        return {"status": "ok"}

    return app


def _repo(owner: str, name: str) -> RepoRef:
    try:
        return parse_repo(f"{owner}/{name}")
    except InvalidRepoUrl as exc:
        raise _not_found("city") from exc


def _matches(if_none_match: str, etag: str) -> bool:
    """A proxy may have made the tag weak, and a client may send several."""
    tags = {tag.strip().removeprefix("W/") for tag in if_none_match.split(",")}
    return etag in tags or "*" in tags


def _gzipped(blob: Blob, headers: dict[str, str]) -> Response:
    headers = {"Content-Encoding": "gzip", "Content-Length": str(blob.size), **headers}
    return StreamingResponse(blob.pieces, media_type="application/octet-stream", headers=headers)


def _add_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def api_error(_: Request, exc: ApiError) -> Response:
        return exc.response

    @app.exception_handler(HTTPException)
    async def http_error(_: Request, exc: HTTPException) -> Response:
        code = {404: "not_found", 405: "method_not_allowed"}.get(exc.status_code, "bad_request")
        return JSONResponse(error_body(code, str(exc.detail)), exc.status_code, exc.headers)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(_: Request, exc: RequestValidationError) -> Response:
        places = {error["loc"][0] for error in exc.errors()}
        if "path" in places:
            return JSONResponse(error_body("not_found", "Not found."), 404)
        if "body" in places:
            return JSONResponse(
                error_body("invalid_url", 'Send JSON like {"url": "https://github.com/o/r"}.'), 400
            )
        return JSONResponse(error_body("bad_request", "A parameter is not valid."), 400)

    @app.exception_handler(psycopg.OperationalError)
    @app.exception_handler(PoolTimeout)
    async def unavailable(_: Request, exc: Exception) -> Response:
        logs.event(_log, "database_unavailable", level=logging.WARNING, exc=exc)
        return JSONResponse(
            error_body("unavailable", "The database is not answering."), 503, {"Retry-After": "5"}
        )
